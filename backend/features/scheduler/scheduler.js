import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import express from 'express';
import authMiddleware from '../../auth/auth.js';
import { isConnected, isMongoSelected } from '../../config/db.js';
import { getConfig, invalidateCache, writeEnvValues } from '../../config/vars.js';
import { getClient } from '../tgcloud/tgwebcloud.js';
import { ScheduledEvent } from './Models/ScheduledEventModel.js';

const router = express.Router();
const CHECK_INTERVAL_MS = 5_000;
const MAX_LATE_MS = 2 * 60_000;
const MAX_RING_MS = 60_000;
const OPERATION_TIMEOUT_MS = 15_000;
const CALL_SETUP_TIMEOUT_MS = 30_000;
const SETUP_TIMEOUT_MS = 60_000;
const CLEANUP_TIMEOUT_MS = 3_000;
const SIDECAR_SHUTDOWN_TIMEOUT_MS = 5_000;
const VOICE_SIDECAR_STARTUP_TIMEOUT_MS = 45_000;
const VOICE_SIDECAR_SCRIPT = fileURLToPath(new URL('./voice-sidecar/server.py', import.meta.url));
const VOICE_SIDECAR_DIRECTORY = path.dirname(VOICE_SIDECAR_SCRIPT);
const VOICE_TTS_VOICE = process.env.VOICE_TTS_VOICE || 'en-IN-NeerjaNeural';
let checkTimer = null;
let checkingEvents = false;
let activeAlert = null;
let voiceSidecar = null;
let lastTestAlertAt = 0;
const TEST_ALERT_COOLDOWN_MS = 60_000;

process.once('exit', () => {
  if (voiceSidecar?.child.exitCode === null) voiceSidecar.child.kill();
});

class EventInputError extends Error {}

function cancelledError() {
  const error = new Error('The previous Telegram voice alert was cancelled.');
  error.code = 'CALL_CANCELLED';
  return error;
}

function timeoutError(message) {
  const error = new Error(message);
  error.code = 'VOICE_ALERT_TIMEOUT';
  return error;
}

function assertAlertActive(alert) {
  if (alert.cancelled) throw cancelledError();
}

export async function withTimeout(promise, timeoutMs, message, cancellation = null) {
  let timer;
  const tasks = [
    Promise.resolve(promise),
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(timeoutError(message)), timeoutMs);
    }),
  ];
  if (cancellation) {
    tasks.push(cancellation.then(() => { throw cancelledError(); }));
  }
  try {
    return await Promise.race(tasks);
  } finally {
    clearTimeout(timer);
  }
}

function waitForAlertOperation(alert, promise, phase, operationTimeoutMs = OPERATION_TIMEOUT_MS) {
  const remaining = alert.deadline - Date.now();
  if (remaining <= 0) throw timeoutError(`Voice-call setup exceeded ${SETUP_TIMEOUT_MS / 1000} seconds while ${phase}.`);
  const timeoutMs = Math.min(operationTimeoutMs, remaining);
  const timeoutMessage = phase === 'placing the Telegram call'
    ? `Timed out after ${Math.round(timeoutMs / 1000)} seconds while placing the Telegram call. The call setup did not finish; check the userbot connection and recipient call eligibility.`
    : `Timed out while ${phase}.`;
  return withTimeout(
    promise,
    timeoutMs,
    timeoutMessage,
    alert.cancellation,
  );
}

export function isConfiguredRecipient(value) {
  return /^\d+$/.test(value) || /^\+[0-9][0-9 ().-]{5,24}$/.test(value);
}

export async function resolveRecipientId(client, value) {
  if (/^\d+$/.test(value)) {
    const id = BigInt(value);
    if (id > 0n) return id;
  } else if (/^\+[0-9][0-9 ().-]{5,24}$/.test(value)) {
    try {
      const user = await client.getEntity(value);
      if (user?.id != null) {
        const id = BigInt(user.id.toString());
        if (id > 0n) return id;
      }
    } catch {
      throw new Error('Could not resolve the alert recipient phone number. Save it as a contact in the connected Telegram account, or use a numeric user ID.');
    }
  }
  throw new Error('Enter a positive Telegram user ID or a phone number saved in the connected account contacts.');
}

export async function sendAlertText(client, target, message) {
  const entity = await client.getInputEntity(target);
  return client.sendMessage(entity, { message });
}

export function getAlertDeliveryStatus(textSent, voiceDelivered) {
  if (voiceDelivered) return 'delivered';
  return textSent ? 'text_only' : 'failed';
}

function getVoicePythonExecutable() {
  const venvPython = process.platform === 'win32'
    ? path.join(VOICE_SIDECAR_DIRECTORY, '.venv', 'Scripts', 'python.exe')
    : path.join(VOICE_SIDECAR_DIRECTORY, '.venv', 'bin', 'python');
  return process.env.PYTGCALLS_PYTHON
    || (existsSync(venvPython) ? venvPython : (process.platform === 'win32' ? 'python' : 'python3'));
}

function runCommand(command, args, env = {}, signal = null, timeoutMs = OPERATION_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (error) reject(error);
      else resolve(stdout.trim());
    };
    const onAbort = () => {
      child.kill();
      finish(cancelledError());
    };
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout = (stdout + chunk).slice(-4000); });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-4000); });
    child.once('error', error => finish(error));
    child.once('close', code => {
      if (code === 0) return finish();
      finish(new Error(stderr.trim() || `${path.basename(command)} exited with code ${code}.`));
    });
    timer = setTimeout(() => {
      child.kill();
      finish(new Error(`${path.basename(command)} timed out while creating the voice alert.`));
    }, timeoutMs);
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }
  });
}

async function synthesizeSpeech(text, alert) {
  const audioPath = path.join(os.tmpdir(), `vinnoflow-alert-${crypto.randomUUID()}.mp3`);

  try {
    await runCommand(getVoicePythonExecutable(), [
      '-m', 'edge_tts',
      '--voice', VOICE_TTS_VOICE,
      '--text', text,
      '--write-media', audioPath,
    ], {}, alert.controller.signal, 20_000);
    assertAlertActive(alert);
    const audioFile = await fs.stat(audioPath);
    if (audioFile.size === 0) throw new Error('The neural speech service produced an empty audio file.');
    const ffprobeModule = await import('ffprobe-static');
    const ffprobePath = ffprobeModule.default?.path || ffprobeModule.path;
    if (typeof ffprobePath !== 'string') throw new Error('The bundled ffprobe executable is unavailable.');
    const duration = Number(await runCommand(ffprobePath, [
      '-v', 'error',
      '-show_entries', 'format=duration',
      '-of', 'default=noprint_wrappers=1:nokey=1',
      audioPath,
    ], {}, alert.controller.signal));
    if (!Number.isFinite(duration) || duration <= 0) throw new Error('Could not determine the generated audio duration.');
    return { audioPath, durationMs: Math.round(duration * 1000) };
  } catch (error) {
    await fs.unlink(audioPath).catch(() => {});
    if (error.code === 'CALL_CANCELLED') throw error;
    if (error.code === 'ENOENT') throw new Error('Python or bundled ffprobe is unavailable. Run npm run build to install voice dependencies.');
    if (/No module named ['"]edge_tts/.test(error.message)) {
      throw new Error('Edge TTS is not installed. Run npm run build to install voice dependencies.');
    }
    throw new Error(`Could not create the voice alert: ${error.message}`);
  }
}

export function getWaveDuration(audio) {
  if (audio.toString('ascii', 0, 4) !== 'RIFF' || audio.toString('ascii', 8, 12) !== 'WAVE') return 0;
  let byteRate = 0;
  let dataSize = 0;
  for (let offset = 12; offset + 8 <= audio.length;) {
    const chunkName = audio.toString('ascii', offset, offset + 4);
    const chunkSize = audio.readUInt32LE(offset + 4);
    const chunkStart = offset + 8;
    if (chunkName === 'fmt ' && chunkSize >= 16) byteRate = audio.readUInt32LE(chunkStart + 8);
    if (chunkName === 'data') dataSize = chunkSize;
    offset = chunkStart + chunkSize + (chunkSize % 2);
  }
  return byteRate > 0 ? Math.round((dataSize / byteRate) * 1000) : 0;
}

export function formatEventAlertMessage(title) {
  return `It is time for ${title}.`;
}

function getVoiceSidecarConfigurationError() {
  const client = getClient();
  const config = getConfig();
  if (!client?.session?.save()) {
    return 'Connect the Telegram user account before using voice alerts.';
  }
  if (!/^\d+$/.test(String(config.API_ID || '')) || !String(config.API_HASH || '').trim()) {
    return 'Configure the Telegram API_ID and API_HASH used by the connected account.';
  }
  return '';
}

export async function resolveRecipientAccessHash(client, target) {
  const peer = await client.getInputEntity(target);
  if (peer?.accessHash === undefined || peer?.accessHash === null) {
    throw new Error('Could not resolve the Telegram recipient access hash from the connected account.');
  }
  return peer.accessHash.toString();
}

function getSidecarPort() {
  const port = Number(process.env.PYTGCALLS_SIDECAR_PORT || 38471);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error('PYTGCALLS_SIDECAR_PORT must be a valid TCP port.');
  }
  return port;
}

async function startVoiceSidecar(alert, userId) {
  const configError = getVoiceSidecarConfigurationError();
  if (configError) throw new Error(configError);
  const client = getClient();
  const config = getConfig();
  const sessionString = client.session.save();
  if (
    voiceSidecar?.spawnError
    || voiceSidecar?.child.exitCode !== null && voiceSidecar?.child.exitCode !== undefined
  ) {
    voiceSidecar = null;
  }

  if (!voiceSidecar) {
    const [ffmpegModule, ffprobeModule] = await Promise.all([
      import('ffmpeg-static'),
      import('ffprobe-static'),
    ]);
    const ffmpegPath = ffmpegModule.default || ffmpegModule;
    const ffprobePath = ffprobeModule.default?.path || ffprobeModule.path;
    if (typeof ffmpegPath !== 'string' || typeof ffprobePath !== 'string') {
      throw new Error('Bundled ffmpeg/ffprobe executables are unavailable for the PyTgCalls sidecar.');
    }

    const port = getSidecarPort();
    const token = crypto.randomUUID();
    const binaryPaths = [path.dirname(ffmpegPath), path.dirname(ffprobePath)].join(path.delimiter);
    const sidecarEnv = {
      PATH: `${binaryPaths}${path.delimiter}${process.env.PATH || ''}`,
      PYTGCALLS_API_ID: String(config.API_ID),
      PYTGCALLS_API_HASH: String(config.API_HASH),
      PYTGCALLS_GRAMJS_SESSION_STRING: sessionString,
      PYTGCALLS_USER_ID: String(userId),
      PYTGCALLS_SIDECAR_PORT: String(port),
      PYTGCALLS_SIDECAR_TOKEN: token,
    };
    for (const key of ['SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR', 'PATHEXT']) {
      if (process.env[key]) sidecarEnv[key] = process.env[key];
    }
    const child = spawn(
      getVoicePythonExecutable(),
      [VOICE_SIDECAR_SCRIPT],
      {
        env: sidecarEnv,
        stdio: ['ignore', 'ignore', 'pipe'],
        windowsHide: true,
      },
    );
    const sidecar = {
      child,
      token,
      url: `http://127.0.0.1:${port}`,
      stderr: '',
      spawnError: null,
    };
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', chunk => {
      sidecar.stderr = `${sidecar.stderr}${chunk}`.slice(-4000);
      for (const line of chunk.trim().split(/\r?\n/)) {
        if (line) console.info(`[scheduler] PyTgCalls sidecar: ${line}`);
      }
    });
    child.once('error', error => { sidecar.spawnError = error; });
    child.once('exit', (code, signal) => {
      if (voiceSidecar === sidecar) voiceSidecar = null;
      if (code !== 0 && code !== null) {
        console.error(`[scheduler] PyTgCalls sidecar exited (${signal || code}).`);
      }
    });
    voiceSidecar = sidecar;
  }

  const sidecar = voiceSidecar;
  const deadline = Date.now() + VOICE_SIDECAR_STARTUP_TIMEOUT_MS;
  let lastError = '';
  let ready = false;
  try {
    while (Date.now() < deadline) {
      assertAlertActive(alert);
      if (sidecar.spawnError) {
        throw new Error(`Could not start the PyTgCalls sidecar: ${sidecar.spawnError.message}`);
      }
      if (sidecar.child.exitCode !== null) {
        throw new Error(`PyTgCalls sidecar exited before becoming ready. ${sidecar.stderr.trim()}`);
      }
      try {
        const response = await fetch(`${sidecar.url}/health`, {
          headers: { Authorization: `Bearer ${sidecar.token}` },
          signal: AbortSignal.timeout(1000),
        });
        if (response.ok) {
          ready = true;
          return sidecar;
        }
        lastError = `HTTP ${response.status}`;
      } catch (error) {
        lastError = error.message;
      }
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    const sidecarOutput = sidecar.stderr.trim();
    throw timeoutError(
      `PyTgCalls sidecar did not become ready within ${VOICE_SIDECAR_STARTUP_TIMEOUT_MS / 1000} seconds. `
      + `Last health check: ${lastError || 'no response'}.`
      + (sidecarOutput ? ` Sidecar output: ${sidecarOutput}` : ''),
    );
  } finally {
    if (!ready && voiceSidecar === sidecar) {
      voiceSidecar = null;
      if (sidecar.child.exitCode === null) sidecar.child.kill();
    }
  }
}

async function requestVoiceSidecar(alert, sidecar, route, payload, timeoutMs = OPERATION_TIMEOUT_MS) {
  const response = await waitForAlertOperation(
    alert,
    fetch(`${sidecar.url}${route}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sidecar.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      signal: alert.controller.signal,
    }),
    route === '/call' ? 'placing the Telegram call' : 'stopping the Telegram call',
    timeoutMs,
  );
  const result = await response.json();
  if (!response.ok || result.ok !== true) {
    throw new Error(result.error || `PyTgCalls sidecar returned HTTP ${response.status}.`);
  }
  return result;
}

async function stopVoiceSidecarCall(sidecar, userId) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), CLEANUP_TIMEOUT_MS - 250);
  try {
    const response = await fetch(`${sidecar.url}/stop`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${sidecar.token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ userId: userId.toString() }),
      signal: controller.signal,
    });
    const result = await response.json();
    if (!response.ok || result.ok !== true) {
      throw new Error(result.error || `PyTgCalls sidecar returned HTTP ${response.status} while stopping.`);
    }
  } finally {
    clearTimeout(timer);
  }
}

function waitForChildExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true);
  return new Promise(resolve => {
    let timer;
    const finish = exited => {
      clearTimeout(timer);
      child.removeListener('exit', onExit);
      resolve(exited);
    };
    const onExit = () => finish(true);
    timer = setTimeout(() => finish(false), timeoutMs);
    child.once('exit', onExit);
  });
}

async function shutdownVoiceSidecar(sidecar) {
  if (sidecar.child.exitCode === null && sidecar.child.signalCode === null) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 2000);
    try {
      const response = await fetch(`${sidecar.url}/shutdown`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sidecar.token}` },
        signal: controller.signal,
      });
      const result = await response.json();
      if (!response.ok || result.ok !== true) {
        throw new Error(result.error || `PyTgCalls sidecar returned HTTP ${response.status} while shutting down.`);
      }
    } catch (error) {
      console.warn('[scheduler] Graceful voice sidecar shutdown failed:', error.message);
    } finally {
      clearTimeout(timer);
    }

    if (!await waitForChildExit(sidecar.child, 2000)) {
      sidecar.child.kill();
      if (!await waitForChildExit(sidecar.child, 1000)) {
        throw new Error('PyTgCalls sidecar did not exit after shutdown.');
      }
    }
  }
  if (voiceSidecar === sidecar) voiceSidecar = null;
}

async function getAlertReadiness(recipientOverride = '') {
  const client = getClient();
  const recipientId = String(recipientOverride || getConfig().OWNER_ID || '').trim();
  let resolvedId = null;
  let recipientError = '';
  let selfCall = false;
  if (!client) {
    recipientError = 'Connect the personal Telegram user account before enabling voice alerts.';
  } else if (isConfiguredRecipient(recipientId)) {
    try {
      resolvedId = await withTimeout(
        resolveRecipientId(client, recipientId),
        OPERATION_TIMEOUT_MS,
        'Telegram recipient lookup timed out.',
      );
      const user = await withTimeout(client.getMe(), OPERATION_TIMEOUT_MS, 'Telegram account check timed out.');
      selfCall = String(user.id) === resolvedId.toString();
      if (!selfCall) {
        await withTimeout(
          resolveRecipientAccessHash(client, resolvedId),
          OPERATION_TIMEOUT_MS,
          'Telegram recipient access check timed out.',
        );
      }
    } catch (error) {
      if (
        error.message.startsWith('Could not resolve the alert recipient')
        || error.message.startsWith('Could not resolve the Telegram recipient access hash')
      ) {
        recipientError = error.message;
        resolvedId = null;
        console.warn('[scheduler] Configured Telegram call recipient could not be resolved.');
      } else {
        throw error;
      }
    }
  } else {
    recipientError = 'Enter a positive Telegram user ID or a phone number saved in the connected account contacts.';
  }
  return {
    connected: Boolean(client),
    recipientConfigured: Boolean(resolvedId),
    selfCall,
    recipientError,
    voiceSidecarConfigured: !getVoiceSidecarConfigurationError(),
    voiceSidecarError: getVoiceSidecarConfigurationError(),
    ready: Boolean(client) && Boolean(resolvedId) && !selfCall,
  };
}

function createAlertState() {
  let resolveCancellation;
  const alert = {
    cancelled: false,
    deadline: Date.now() + SETUP_TIMEOUT_MS,
    controller: new AbortController(),
    cancellation: new Promise(resolve => { resolveCancellation = resolve; }),
    cleanupPromise: null,
    callCleanupPromise: Promise.resolve(),
    sidecarCleanupPromise: Promise.resolve(),
    audioPath: null,
    stopCall: null,
    stopSidecar: null,
    target: null,
    unsubscribe: null,
    connected: null,
  };
  alert.cancel = () => {
    if (alert.cancelled) return;
    alert.cancelled = true;
    alert.controller.abort();
    resolveCancellation();
  };
  return alert;
}

function cleanupCallClient(alert) {
  if (!alert.stopCall) return Promise.resolve();
  alert.callCleanupPromise = alert.callCleanupPromise.then(async () => {
    await tryCleanup('Stopping Telegram voice call', alert.stopCall);
  });
  return alert.callCleanupPromise;
}

function cleanupVoiceSidecar(alert) {
  if (!alert.stopSidecar) return Promise.resolve();
  alert.sidecarCleanupPromise = alert.sidecarCleanupPromise.then(async () => {
    await tryCleanup('Stopping Telegram voice sidecar', alert.stopSidecar, SIDECAR_SHUTDOWN_TIMEOUT_MS);
  });
  return alert.sidecarCleanupPromise;
}

function cleanupAfterCancellation(alert, operation) {
  const finishCleanup = async () => {
    if (!alert.cancelled) return;
    await cleanupCallClient(alert);
    await cleanupVoiceSidecar(alert);
    await removeAlertAudio(alert);
  };
  Promise.resolve(operation).then(finishCleanup, finishCleanup).catch(error => {
    console.error('[scheduler] Could not stop a late Telegram call operation:', error.message);
  });
}

async function tryCleanup(label, operation, timeoutMs = CLEANUP_TIMEOUT_MS) {
  try {
    await withTimeout(
      Promise.resolve().then(operation),
      timeoutMs,
      `${label} timed out.`,
    );
  } catch (error) {
    console.error(`[scheduler] ${label} failed:`, error.message);
  }
}

async function removeAlertAudio(alert) {
  if (!alert.audioPath) return;
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      await fs.unlink(alert.audioPath);
      return;
    } catch (error) {
      if (error.code === 'ENOENT') return;
      if (!['EBUSY', 'EPERM'].includes(error.code) || attempt === 7) {
        console.error('[scheduler] Could not remove voice alert audio:', error.message);
        return;
      }
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
}

function cleanupAlert(alert) {
  if (alert.cleanupPromise) return alert.cleanupPromise;
  alert.cleanupPromise = (async () => {
    try {
      if (alert.unsubscribe) await tryCleanup('Removing Telegram call listener', alert.unsubscribe);
      await cleanupCallClient(alert);
      await cleanupVoiceSidecar(alert);
      await removeAlertAudio(alert);
    } finally {
      if (activeAlert === alert) activeAlert = null;
    }
  })();
  return alert.cleanupPromise;
}

async function cancelActiveAlert() {
  if (!activeAlert) return;
  const previous = activeAlert;
  previous.cancel();
  await cleanupAlert(previous);
}

async function waitForAlertCompletion(alert, durationMs) {
  let ringTimer;
  try {
    const answered = await Promise.race([
      alert.connected,
      new Promise(resolve => { ringTimer = setTimeout(() => resolve(false), MAX_RING_MS); }),
      alert.cancellation.then(() => { throw cancelledError(); }),
    ]);
    if (!answered) {
      const error = new Error('The Telegram voice call was not answered in time.');
      error.code = 'CALL_NOT_ANSWERED';
      throw error;
    }
    await withTimeout(
      new Promise(resolve => setTimeout(resolve, durationMs + 1500)),
      durationMs + 5000,
      'Telegram voice playback did not finish in time.',
      alert.cancellation,
    );
    return { answered: true };
  } finally {
    clearTimeout(ringTimer);
    await cleanupAlert(alert);
  }
}

async function sendVoiceAlert(message, {
  source = 'scheduled',
  waitForCompletion = true,
  onTextSent = null,
} = {}) {
  if (activeAlert) {
    if (source === 'scheduled' && activeAlert.source === 'test') {
      await cancelActiveAlert();
    } else {
      throw new Error('Another Telegram voice alert is already in progress.');
    }
  }
  if (activeAlert) throw new Error('The previous Telegram voice alert is still stopping. Try again shortly.');

  const alert = createAlertState();
  alert.source = source;
  activeAlert = alert;
  let textSent = false;
  let textError = '';
  try {
    const client = getClient();
    if (!client) throw new Error('Connect the Telegram user account before sending voice alerts.');
    const recipientId = String(getConfig().OWNER_ID || '').trim();
    const target = await waitForAlertOperation(
      alert,
      resolveRecipientId(client, recipientId),
      'resolving the Telegram call recipient',
    );
    alert.target = target;
    assertAlertActive(alert);
    try {
      await waitForAlertOperation(
        alert,
        sendAlertText(client, target, message),
        'sending the Telegram text alert',
      );
      textSent = true;
      if (onTextSent) {
        Promise.resolve().then(onTextSent).catch(error => {
          console.error('[scheduler] Could not record sent text alert:', error.message);
        });
      }
      console.info('[scheduler] Telegram text alert sent.');
    } catch (error) {
      if (error.code === 'CALL_CANCELLED') throw error;
      textError = error.message || 'Telegram text alert failed.';
      console.error('[scheduler] Telegram text alert failed:', textError);
    }

    const sidecarConfigurationError = getVoiceSidecarConfigurationError();
    if (sidecarConfigurationError) throw new Error(sidecarConfigurationError);
    const user = await waitForAlertOperation(alert, client.getMe(), 'checking the Telegram account');
    if (String(user.id) === target.toString()) {
      throw new Error('Telegram cannot place a voice call to the same account that is calling.');
    }
    const accessHash = await waitForAlertOperation(
      alert,
      resolveRecipientAccessHash(client, target),
      'resolving the Telegram call recipient',
    );

    const speech = await synthesizeSpeech(message, alert);
    alert.audioPath = speech.audioPath;
    assertAlertActive(alert);
    const sidecar = await waitForAlertOperation(
      alert,
      startVoiceSidecar(alert, user.id),
      'starting the PyTgCalls voice sidecar',
      VOICE_SIDECAR_STARTUP_TIMEOUT_MS + 1000,
    );
    alert.stopCall = () => stopVoiceSidecarCall(sidecar, target);
    alert.stopSidecar = () => shutdownVoiceSidecar(sidecar);

    let resolveConnected;
    alert.connected = new Promise(resolve => { resolveConnected = resolve; });
    const callRequest = requestVoiceSidecar(
      alert,
      sidecar,
      '/call',
      { userId: target.toString(), accessHash, audioPath: speech.audioPath },
      CALL_SETUP_TIMEOUT_MS,
    );
    cleanupAfterCancellation(alert, callRequest);
    await callRequest;
    assertAlertActive(alert);
    resolveConnected(true);
    console.info('[scheduler] PyTgCalls private call connected.');

    const completion = waitForAlertCompletion(alert, speech.durationMs);
    completion.catch(error => {
      if (error.code !== 'CALL_CANCELLED') console.error('[scheduler] Telegram voice alert ended:', error.message);
    });
    if (waitForCompletion) {
      await completion;
      return {
        textSent,
        voiceStatus: 'delivered',
        alertError: textError,
      };
    }
    return {
      started: true,
      textSent,
      voiceStatus: 'calling',
      alertError: textError,
      completion,
    };
  } catch (error) {
    alert.cancel();
    await cleanupAlert(alert);
    if (textSent) {
      return {
        textSent: true,
        voiceStatus: getAlertDeliveryStatus(true, false),
        alertError: error.message || 'Telegram voice alert failed.',
      };
    }
    if (textError) error.message = `${error.message || 'Telegram voice alert failed.'} Text alert also failed: ${textError}`;
    throw error;
  }
}

async function finishDueEvent(event) {
  const eventTime = new Date(event.startsAt).getTime();
  if (!Number.isFinite(eventTime)) {
    await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'scheduled' }, {
      status: 'failed',
      alertStatus: 'failed',
      alertError: 'The saved event date is invalid.',
    });
    return;
  }

  if (Date.now() - eventTime > MAX_LATE_MS) {
    await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'scheduled' }, {
      status: 'missed',
      alertStatus: event.alertEnabled ? 'missed' : 'disabled',
      alertError: event.alertEnabled ? 'The server was unavailable at the event time; late calls are skipped.' : '',
    });
    return;
  }

  const nextStatus = event.alertEnabled ? 'calling' : 'completed';
  const nextAlertStatus = event.alertEnabled ? 'calling' : 'disabled';
  const claim = await ScheduledEvent.updateOne(
    { eventId: event.eventId, status: 'scheduled' },
    { status: nextStatus, alertStatus: nextAlertStatus, alertError: '' },
  );
  if (!claim.matchedCount) return;
  if (!event.alertEnabled) return;

  try {
    const result = await sendVoiceAlert(formatEventAlertMessage(event.title), {
      source: 'scheduled',
      onTextSent: () => ScheduledEvent.updateOne(
        { eventId: event.eventId, status: 'calling' },
        { alertStatus: 'text_sent' },
      ),
    });
    await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'calling' }, {
      status: 'completed',
      alertStatus: getAlertDeliveryStatus(result.textSent, result.voiceStatus === 'delivered'),
      alertError: result.alertError || '',
    });
  } catch (error) {
    const missed = error.code === 'CALL_NOT_ANSWERED';
    await ScheduledEvent.updateOne({ eventId: event.eventId, status: 'calling' }, {
      status: missed ? 'missed' : 'failed',
      alertStatus: missed ? 'missed' : 'failed',
      alertError: error.message || 'Telegram voice alert failed.',
    });
    console.error(`[scheduler] Voice alert failed for event ${event.eventId}:`, error.message);
  }
}

async function checkDueEvents() {
  if (checkingEvents) return;
  if (isMongoSelected() && !isConnected()) return;
  checkingEvents = true;
  try {
    const events = await ScheduledEvent.find({
      status: 'scheduled',
      startsAt: { $lte: new Date().toISOString() },
    }).sort({ startsAt: 1 }).lean();
    for (const event of events) await finishDueEvent(event);
  } catch (error) {
    console.error('[scheduler] Could not process due events:', error.message);
  } finally {
    checkingEvents = false;
  }
}

export function startScheduler() {
  if (checkTimer) return;
  void recoverInterruptedAlerts().then(() => checkDueEvents()).catch(error => {
    console.error('[scheduler] Could not recover interrupted alerts:', error.message);
  });
  checkTimer = setInterval(() => { void checkDueEvents(); }, CHECK_INTERVAL_MS);
}

export async function recoverInterruptedAlerts(model = ScheduledEvent) {
  const interruptedEvents = await model.find({ status: 'calling' }).lean();
  for (const event of interruptedEvents) {
    const textWasSent = event.alertStatus === 'text_sent';
    await model.updateOne({
      eventId: event.eventId,
      status: 'calling',
      alertStatus: textWasSent ? 'text_sent' : { $ne: 'text_sent' },
    }, textWasSent ? {
      status: 'completed',
      alertStatus: 'text_only',
      alertError: 'The server restarted after sending the text alert but before completing the voice call.',
    } : {
      status: 'failed',
      alertStatus: 'failed',
      alertError: 'The server restarted while this alert was in progress.',
    });
  }
}

export function parseEventInput(body, existing = null, now = Date.now()) {
  const title = typeof body?.title === 'string' ? body.title.trim() : existing?.title;
  const startsAtValue = body?.startsAt ?? existing?.startsAt;
  const startsAt = new Date(startsAtValue);
  const alertEnabled = typeof body?.alertEnabled === 'boolean'
    ? body.alertEnabled
    : existing?.alertEnabled ?? false;
  if (!title || title.length > 120) throw new EventInputError('Event name must be between 1 and 120 characters.');
  if (!Number.isFinite(startsAt.getTime())) throw new EventInputError('Choose a valid event date and time.');
  if (!existing && startsAt.getTime() < now + 10_000) throw new EventInputError('Choose an event time at least 10 seconds in the future.');
  if (existing && startsAt.getTime() < now + 10_000 && alertEnabled && !existing.alertEnabled) {
    throw new EventInputError('Voice alerts can only be enabled for future events.');
  }
  if (startsAt.getTime() > now + 5 * 365 * 24 * 60 * 60 * 1000) {
    throw new EventInputError('Events can be scheduled up to five years ahead.');
  }
  return { title, startsAt, alertEnabled };
}

router.get('/owner-id', authMiddleware, (_req, res) => {
  res.json({ ok: true, configured: Boolean(String(process.env.OWNER_ID || '').trim()) });
});

router.post('/owner-id', authMiddleware, async (req, res) => {
  const currentOwnerId = String(process.env.OWNER_ID || '').trim();
  if (currentOwnerId) {
    return res.status(409).json({ ok: false, error: 'The global Telegram alert recipient is already configured.' });
  }
  const ownerId = typeof req.body?.ownerId === 'string' ? req.body.ownerId.trim() : '';
  if (!isConfiguredRecipient(ownerId)) {
    return res.status(400).json({ ok: false, error: 'Enter a Telegram user ID or a phone number saved in the connected account contacts.' });
  }
  try {
    const readiness = await getAlertReadiness(ownerId);
    if (!readiness.ready) {
      const error = readiness.selfCall
        ? 'The alert recipient must be a different Telegram user than the connected calling account.'
        : readiness.recipientError || 'Connect a personal Telegram account before setting the alert recipient.';
      return res.status(409).json({ ok: false, error });
    }
    writeEnvValues({ OWNER_ID: ownerId });
    invalidateCache();
    res.json({ ok: true, configured: true });
  } catch (error) {
    console.error('[scheduler] Could not save the Telegram alert recipient:', error.message);
    res.status(503).json({ ok: false, error: 'Could not verify or save the Telegram alert recipient.' });
  }
});

router.get('/status', authMiddleware, async (_req, res) => {
  try {
    res.json({ ok: true, ...(await getAlertReadiness()) });
  } catch (error) {
    console.error('[scheduler] Could not check Telegram alert readiness:', error.message);
    res.status(503).json({ ok: false, error: 'Could not verify Telegram voice-call readiness.' });
  }
});

router.get('/events', authMiddleware, async (_req, res) => {
  try {
    const events = await ScheduledEvent.find({}).lean();
    events.sort((left, right) => new Date(left.startsAt) - new Date(right.startsAt));
    res.json({ ok: true, events });
  } catch (error) {
    console.error('[scheduler] Could not load events:', error.message);
    res.status(500).json({ ok: false, error: 'Could not load scheduled events.' });
  }
});

router.post('/events', authMiddleware, async (req, res) => {
  let values;
  try {
    values = parseEventInput(req.body);
    if (values.alertEnabled) {
      const readiness = await getAlertReadiness();
      if (!readiness.ready) {
        const error = readiness.selfCall
          ? 'The alert recipient must be a Telegram user other than the connected calling account.'
          : readiness.recipientError || 'Connect a personal Telegram account and configure the voice-call recipient.';
        return res.status(409).json({ ok: false, error });
      }
    }
  } catch (error) {
    if (error instanceof EventInputError) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    console.error('[scheduler] Could not validate alert settings:', error.message);
    return res.status(503).json({ ok: false, error: 'Could not verify Telegram voice-call readiness.' });
  }
  try {
    const event = await ScheduledEvent.create({
      eventId: crypto.randomUUID(),
      ...values,
      status: 'scheduled',
      alertStatus: values.alertEnabled ? 'pending' : 'disabled',
    });
    res.status(201).json({ ok: true, event });
  } catch (error) {
    console.error('[scheduler] Could not create event:', error.message);
    res.status(500).json({ ok: false, error: 'Could not create the event.' });
  }
});

router.patch('/events/:eventId', authMiddleware, async (req, res) => {
  try {
    const event = await ScheduledEvent.findOne({ eventId: req.params.eventId }).lean();
    if (!event) return res.status(404).json({ ok: false, error: 'Event not found.' });
    if (event.status !== 'scheduled') {
      return res.status(409).json({ ok: false, error: 'Only upcoming events can be changed.' });
    }
    let values;
    try {
      values = parseEventInput(req.body, event);
    } catch (error) {
      return res.status(400).json({ ok: false, error: error.message });
    }
    if (values.alertEnabled && new Date(values.startsAt).getTime() > Date.now()) {
      const readiness = await getAlertReadiness();
      if (!readiness.ready) {
        const error = readiness.selfCall
          ? 'The alert recipient must be a Telegram user other than the connected calling account.'
          : readiness.recipientError || 'Connect a personal Telegram account and configure the voice-call recipient.';
        return res.status(409).json({ ok: false, error });
      }
    }
    const startsInFuture = new Date(values.startsAt).getTime() > Date.now();
    const nextStatus = startsInFuture
      ? 'scheduled'
      : event.status === 'scheduled'
        ? (values.alertEnabled ? 'missed' : 'completed')
        : event.status;
    const nextAlertStatus = startsInFuture
      ? (values.alertEnabled ? 'pending' : 'disabled')
      : event.status === 'scheduled'
        ? (values.alertEnabled ? 'missed' : 'disabled')
        : (values.alertEnabled ? event.alertStatus : 'disabled');
    const updatedCount = await ScheduledEvent.updateOne(
      { eventId: event.eventId, status: { $ne: 'calling' } },
      {
        ...values,
        status: nextStatus,
        alertStatus: nextAlertStatus,
        alertError: startsInFuture || event.status !== 'scheduled'
          ? ''
          : values.alertEnabled
            ? 'The event time has passed; no voice call was placed.'
            : '',
      },
    );
    if (!updatedCount.matchedCount) {
      return res.status(409).json({ ok: false, error: 'This event is currently in progress and cannot be changed.' });
    }
    const updated = await ScheduledEvent.findOne({ eventId: event.eventId }).lean();
    res.json({ ok: true, event: updated });
  } catch (error) {
    console.error('[scheduler] Could not update event:', error.message);
    res.status(500).json({ ok: false, error: 'Could not update the event.' });
  }
});

router.delete('/events/:eventId', authMiddleware, async (req, res) => {
  try {
    const event = await ScheduledEvent.findOne({ eventId: req.params.eventId }).lean();
    if (!event) return res.status(404).json({ ok: false, error: 'Event not found.' });
    if (event.status === 'calling') {
      return res.status(409).json({ ok: false, error: 'An event with an active Telegram call cannot be deleted.' });
    }
    const result = await ScheduledEvent.deleteOne({ eventId: req.params.eventId, status: { $ne: 'calling' } });
    if (!result.deletedCount) {
      return res.status(409).json({ ok: false, error: 'This event is currently in progress and cannot be deleted.' });
    }
    res.json({ ok: true });
  } catch (error) {
    console.error('[scheduler] Could not delete event:', error.message);
    res.status(500).json({ ok: false, error: 'Could not delete the event.' });
  }
});

router.post('/test-alert', authMiddleware, async (req, res) => {
  try {
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    if (title.length > 120) {
      return res.status(400).json({ ok: false, error: 'Event name must be between 1 and 120 characters.' });
    }
    if (activeAlert?.source === 'scheduled') {
      return res.status(409).json({ ok: false, error: 'A scheduled voice alert is in progress. Try the test again after it finishes.' });
    }
    if (activeAlert) {
      return res.status(409).json({ ok: false, error: 'Another Telegram voice alert is already in progress.' });
    }
    const cooldownRemaining = lastTestAlertAt + TEST_ALERT_COOLDOWN_MS - Date.now();
    if (cooldownRemaining > 0) {
      return res.status(429).json({
        ok: false,
        error: `Please wait ${Math.ceil(cooldownRemaining / 1000)} seconds before testing another alert.`,
      });
    }
    const alertRequest = sendVoiceAlert(formatEventAlertMessage(title || 'your event'), {
      source: 'test',
      waitForCompletion: false,
    });
    lastTestAlertAt = Date.now();
    const result = await alertRequest;
    if (result.voiceStatus === 'text_only') {
      return res.status(200).json({
        ok: true,
        textSent: true,
        voiceStatus: 'text_only',
        message: `Telegram text alert sent, but the voice call failed: ${result.alertError}`,
      });
    }
    res.status(202).json({
      ok: true,
      textSent: result.textSent,
      voiceStatus: result.voiceStatus,
      message: result.textSent
        ? `Telegram text alert sent. ${result.voiceStatus === 'calling' ? 'The voice call is starting; the recipient must answer to hear it.' : 'The voice call is starting.'}`
        : `The voice call is starting, but the Telegram text alert failed: ${result.alertError}`,
    });
  } catch (error) {
    console.error('[scheduler] Test alert failed:', error.code || 'UNKNOWN', error.message || 'Unknown error.');
    const status = error.code === 'VOICE_ALERT_TIMEOUT'
      ? 504
      : (error.message || '').includes('already in progress') ? 409 : 400;
    res.status(status).json({ ok: false, error: error.message || 'Test voice call failed.' });
  }
});

export default router;
