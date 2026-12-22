import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const backendDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sidecarDirectory = path.join(backendDirectory, 'features', 'scheduler', 'voice-sidecar');
const requirementsPath = path.join(sidecarDirectory, 'requirements.txt');
const venvDirectory = path.join(sidecarDirectory, '.venv');
const venvPython = process.platform === 'win32'
  ? path.join(venvDirectory, 'Scripts', 'python.exe')
  : path.join(venvDirectory, 'bin', 'python');

function findPython() {
  const candidates = process.platform === 'win32'
    ? [['py', ['-3']], ['python', []], ['python3', []]]
    : [['python3', []], ['python', []]];

  for (const [command, prefixArgs] of candidates) {
    const result = spawnSync(command, [...prefixArgs, '--version'], {
      encoding: 'utf8',
      windowsHide: true,
    });
    if (result.error || result.status !== 0) continue;

    const version = `${result.stdout || ''} ${result.stderr || ''}`.match(/Python\s+(\d+)\.(\d+)/i);
    if (version && (Number(version[1]) > 3 || (Number(version[1]) === 3 && Number(version[2]) >= 10))) {
      return { command, prefixArgs };
    }
  }

  throw new Error('Python 3.10+ is required to set up voice alerts. Install Python and run npm run build again.');
}

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}.`);
}

const python = findPython();
if (!existsSync(venvPython)) {
  run(python.command, [...python.prefixArgs, '-m', 'venv', venvDirectory]);
}
run(venvPython, ['-m', 'pip', 'install', '-r', requirementsPath]);
console.log('Voice runtime is ready. npm start will use the project Python environment.');
