// features/tgcloud/tgwebcloud.js

import fs from "fs";
import path from "path";
import os from "os";
import crypto from "crypto";
import multer from "multer";
import bigInt from "big-integer";
import { TelegramClient, Api } from "teleproto";
import { StringSession } from "teleproto/sessions/index.js";
import { CustomFile } from "teleproto/client/uploads.js";
import authMiddleware from "../../auth/auth.js";
import { Folder, FolderFile, ShareLink } from "./Models/FileModels.js";
import { Settings } from "../settings/Models/SettingsModel.js";
import { getConfig, refreshConfigFromDB } from "../../config/vars.js";
import { parseUploadRelativePath } from "./uploadPaths.js";

const CHUNK   = 1024 * 1024;
const PREFETCH = 15;
const TELEGRAM_MESSAGE_CACHE_TTL_MS = 5 * 60 * 1000;

const senders   = new Map();
const metaCache = new Map();
const telegramMessageCache = new Map();
const telegramMessagePrefetches = new Map();
const chunkCache = {
  data: new Map(),
  maxAge: 120000,
  maxSize: 50,
  key: (id, off) => `${id}_${off}`,
  get(id, off) {
    const k = this.key(id, off);
    const e = this.data.get(k);
    if (!e) return null;
    if (Date.now() - e.ts > this.maxAge) { this.data.delete(k); return null; }
    e.ts = Date.now();
    return e.buf;
  },
  set(id, off, buf) {
    if (this.data.size >= this.maxSize) {
      const old = [...this.data.entries()].sort((a, b) => a[1].ts - b[1].ts);
      for (let i = 0; i < 10; i++) this.data.delete(old[i][0]);
    }
    this.data.set(this.key(id, off), { buf, ts: Date.now() });
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cacheTelegramMessage(channelId, message) {
  if (!message?.id) return;
  const key = `${channelId}:${message.id}`;
  if (telegramMessageCache.size >= 500) {
    telegramMessageCache.delete(telegramMessageCache.keys().next().value);
  }
  telegramMessageCache.set(key, {
    message,
    expiresAt: Date.now() + TELEGRAM_MESSAGE_CACHE_TTL_MS,
  });
}

function getCachedTelegramMessage(channelId, messageId) {
  const key = `${channelId}:${messageId}`;
  const cached = telegramMessageCache.get(key);
  if (!cached || cached.expiresAt <= Date.now()) {
    telegramMessageCache.delete(key);
    return null;
  }
  return cached.message;
}

async function getTelegramMessage(channelId, messageId, peer) {
  let message = getCachedTelegramMessage(channelId, messageId);
  if (message) return message;

  const key = `${channelId}:${messageId}`;
  const prefetch = telegramMessagePrefetches.get(key);
  if (prefetch) await prefetch;
  message = getCachedTelegramMessage(channelId, messageId);
  if (message) return message;

  const client = getClient();
  if (!client) throw new Error("Cloud not connected");
  [message] = await client.getMessages(peer, { ids: [Number(messageId)] });
  cacheTelegramMessage(channelId, message);
  return message;
}

async function prefetchTelegramMessages(files) {
  const client = getClient();
  if (!client) return;
  const groups = new Map();
  for (const file of files) {
    if (!file.messageId || !file.channelId) continue;
    const key = `${file.channelId}:${file.channelAccessHash || ""}`;
    if (!groups.has(key)) groups.set(key, { ...file, ids: [] });
    groups.get(key).ids.push(Number(file.messageId));
  }
  for (const group of groups.values()) {
    const peer = group.channelAccessHash
      ? new Api.InputPeerChannel({
          channelId: bigInt(group.channelId),
          accessHash: bigInt(group.channelAccessHash),
        })
      : group.channelId;
    const pending = client.getMessages(peer, { ids: group.ids });
    const keys = group.ids.map(id => `${group.channelId}:${id}`);
    for (const key of keys) telegramMessagePrefetches.set(key, pending);
    try {
      const messages = await pending;
      for (const message of messages) cacheTelegramMessage(group.channelId, message);
    } finally {
      for (const key of keys) {
        if (telegramMessagePrefetches.get(key) === pending) telegramMessagePrefetches.delete(key);
      }
    }
  }
}

let _client = null;
const pendingAuth = new Map();
const AUTH_EXPIRY_MS = 10 * 60 * 1000;
const CHAT_PAGE_SIZE = 10;
const MESSAGE_PAGE_SIZE = 20;
const SOURCE_CACHE_TTL_MS = 30 * 60 * 1000;
const sourceDialogCache = new Map();
const dialogPageCursors = new Map();

function clearSourceDialogCache() {
  sourceDialogCache.clear();
  dialogPageCursors.clear();
}

function getCachedSourceDialog(peerId) {
  const cached = sourceDialogCache.get(String(peerId));
  if (!cached || cached.expiresAt <= Date.now()) {
    sourceDialogCache.delete(String(peerId));
    return null;
  }
  return cached.dialog;
}

async function getSourceDialogPage(client, cursor, excludedChannelId) {
  let pageOptions = { limit: CHAT_PAGE_SIZE + 1 };
  if (cursor) {
    const savedCursor = dialogPageCursors.get(cursor);
    if (!savedCursor || savedCursor.expiresAt <= Date.now()) return null;
    pageOptions = {
      ...pageOptions,
      offsetDate: savedCursor.offsetDate,
      offsetId: savedCursor.offsetId,
      offsetPeer: savedCursor.offsetPeer,
      ignorePinned: true,
    };
  }

  const dialogs = await client.getDialogs(pageOptions);
  if (cursor) dialogPageCursors.delete(cursor);
  const chats = [];
  for (const dialog of dialogs) {
    const peerId = dialog.id?.toString();
    if (!peerId || String(dialog.entity?.id) === String(excludedChannelId || "")) continue;
    sourceDialogCache.set(peerId, {
      dialog,
      expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
    });
    chats.push({
      peerId,
      title: dialog.title || dialog.name || "Telegram chat",
      photoUrl: dialog.entity?.photo
        ? `/api/cloud/source-chats/${encodeURIComponent(peerId)}/photo`
        : "",
    });
    if (chats.length === CHAT_PAGE_SIZE) break;
  }

  const hasMore = dialogs.length > CHAT_PAGE_SIZE;
  const lastDialog = chats.length
    ? dialogs.find(dialog => dialog.id?.toString() === chats[chats.length - 1].peerId)
    : null;
  let nextCursor = "";
  if (hasMore && lastDialog?.message) {
    nextCursor = crypto.randomBytes(12).toString("hex");
    dialogPageCursors.set(nextCursor, {
      offsetDate: lastDialog.message.date,
      offsetId: lastDialog.message.id,
      offsetPeer: lastDialog.inputEntity,
      expiresAt: Date.now() + SOURCE_CACHE_TTL_MS,
    });
  }
  return { chats, hasMore, nextCursor };
}

async function getTelegramSettings() {
  let doc = await Settings.findOne({});
  if (!doc) doc = await Settings.create({});
  return doc;
}

function getApiCredentials(doc) {
  const cfg = getConfig();
  const apiId = cfg.API_ID || doc?.telegram?.apiId;
  const apiHash = cfg.API_HASH || doc?.telegram?.apiHash;
  if (!apiId || !apiHash || !/^\d+$/.test(String(apiId))) {
    throw new Error("Telegram login is not configured on this Vinnoflow server.");
  }
  return { apiId: Number(apiId), apiHash: String(apiHash) };
}

function makeTelegramClient(apiId, apiHash, session = "") {
  return new TelegramClient(new StringSession(session), apiId, apiHash, { connectionRetries: 5 });
}

async function getStorageChannel(client = getClient(), createIfMissing = false) {
  if (!client) throw new Error("Connect your Telegram account first.");
  const doc = await getTelegramSettings();
  let channelId = doc.telegram?.storageChannelId;
  let accessHash = doc.telegram?.storageChannelAccessHash;
  let peer;

  if (channelId && accessHash) {
    peer = new Api.InputPeerChannel({
      channelId: bigInt(channelId),
      accessHash: bigInt(accessHash),
    });
  } else {
    if (!createIfMissing) return null;
    const result = await client.invoke(new Api.channels.CreateChannel({
      broadcast: true,
      megagroup: false,
      title: "Vinnoflow",
      about: "Private file storage for Vinnoflow.",
    }));
    const channel = result.chats?.find(chat => chat instanceof Api.Channel);
    if (!channel?.id || !channel?.accessHash) {
      throw new Error("Telegram did not return the new Vinnoflow channel details.");
    }
    channelId = channel.id.toString();
    accessHash = channel.accessHash.toString();
    peer = new Api.InputPeerChannel({ channelId: channel.id, accessHash: channel.accessHash });
    doc.telegram.storageChannelId = channelId;
    doc.telegram.storageChannelAccessHash = accessHash;
    await doc.save();
  }

  await client.invoke(new Api.folders.EditPeerFolders({
    folderPeers: [new Api.InputFolderPeer({ peer, folderId: 1 })],
  }));
  return { channelId: String(channelId), accessHash: String(accessHash), peer };
}

async function completeTelegramLogin(pending, user) {
  if (user?.bot) throw new Error("Telegram returned a bot account. Sign in with a personal account.");
  const doc = await getTelegramSettings();
  doc.telegram.apiId = String(pending.apiCredentials.apiId);
  doc.telegram.apiHash = pending.apiCredentials.apiHash;
  doc.telegram.session = pending.client.session.save();
  doc.telegram.connected = true;
  doc.telegram.userId = String(user.id);
  doc.telegram.phoneNumber = pending.phoneNumber;
  await doc.save();
  clearSourceDialogCache();
  _client = pending.client;
  try {
    await getStorageChannel(_client, true);
  } catch (error) {
    console.error("[tgwebcloud] User connected, but storage channel setup failed:", error.message);
    throw new Error(`Telegram connected, but the private Vinnoflow channel could not be created: ${error.message}`);
  }
  await refreshConfigFromDB();
  return { ok: true, connected: true };
}

function removePendingAuth(sessionId, disconnect = true) {
  const pending = pendingAuth.get(sessionId);
  if (!pending) return;
  clearTimeout(pending.expiry);
  pendingAuth.delete(sessionId);
  if (disconnect && pending.client !== _client) pending.client.disconnect().catch(() => {});
}

export async function requestTelegramCode(sessionId, phoneNumber) {
  if (_client) throw new Error("A Telegram account is already connected.");
  const normalizedPhone = String(phoneNumber || "").trim();
  if (!/^\+[1-9]\d{6,14}$/.test(normalizedPhone)) {
    throw new Error("Enter your phone number in international format, for example +14155552671.");
  }
  removePendingAuth(sessionId);
  const doc = await getTelegramSettings();
  const apiCredentials = getApiCredentials(doc);
  const client = makeTelegramClient(apiCredentials.apiId, apiCredentials.apiHash);
  try {
    await client.connect();
    const { phoneCodeHash, isCodeViaApp } = await client.sendCode(apiCredentials, normalizedPhone);
    const pending = { client, apiCredentials, phoneNumber: normalizedPhone, phoneCodeHash };
    pending.expiry = setTimeout(() => removePendingAuth(sessionId), AUTH_EXPIRY_MS);
    pending.expiry.unref?.();
    pendingAuth.set(sessionId, pending);
    return { ok: true, isCodeViaApp };
  } catch (error) {
    await client.disconnect().catch(() => {});
    throw error;
  }
}

export async function verifyTelegramCode(sessionId, phoneCode) {
  const pending = pendingAuth.get(sessionId);
  if (!pending) throw new Error("Login attempt expired. Request a new code.");
  try {
    const result = await pending.client.invoke(new Api.auth.SignIn({
      phoneNumber: pending.phoneNumber,
      phoneCodeHash: pending.phoneCodeHash,
      phoneCode: String(phoneCode || "").trim(),
    }));
    if (result instanceof Api.auth.AuthorizationSignUpRequired) {
      throw new Error("This phone number is not registered with Telegram.");
    }
    removePendingAuth(sessionId, false);
    return await completeTelegramLogin(pending, result.user);
  } catch (error) {
    if (error.errorMessage === "SESSION_PASSWORD_NEEDED") {
      return { ok: true, requiresPassword: true };
    }
    throw error;
  }
}

export async function verifyTelegramPassword(sessionId, password) {
  const pending = pendingAuth.get(sessionId);
  if (!pending) throw new Error("Login attempt expired. Request a new code.");
  if (typeof password !== "string" || !password) throw new Error("Telegram 2FA password is required.");
  const user = await pending.client.signInWithPassword(pending.apiCredentials, {
    password: async () => password,
    onError: error => { throw error; },
  });
  removePendingAuth(sessionId, false);
  return completeTelegramLogin(pending, user);
}

export async function initClient() {
  if (_client) return _client;
  const doc = await Settings.findOne({}).lean();
  const session = doc?.telegram?.session || getConfig().TG_SESSION || "";
  if (!session) return null;
  let client;
  try {
    const apiCredentials = getApiCredentials(doc);
    client = makeTelegramClient(apiCredentials.apiId, apiCredentials.apiHash, session);
    await client.connect();
    const user = await client.getMe();
    if (user?.bot) {
      await client.disconnect();
      console.warn("[tgwebcloud] Saved Telegram session is a bot session; sign in with a personal account.");
      return null;
    }
    _client = client;
    clearSourceDialogCache();
    await getStorageChannel(client, true);
    const settings = await getTelegramSettings();
    settings.telegram.session = client.session.save();
    settings.telegram.connected = true;
    settings.telegram.userId = String(user.id);
    await settings.save();
    console.log("[tgwebcloud] User Telegram session restored.");
    return client;
  } catch (error) {
    _client = null;
    if (client) await client.disconnect().catch(() => {});
    console.warn("[tgwebcloud] Could not restore Telegram user session:", error.message);
    return null;
  }
}

export function getClient() { return _client; }

let _app = null;
async function getApp() {
  if (_app) return _app;
  const mod = await import("../../app.js");
  _app = mod.app;
  return _app;
}

const MAX_FILES_PER_UPLOAD = 20;
// Stream straight to disk instead of buffering in memory — with up to
// MAX_FILES_PER_UPLOAD files at 2GB each, memoryStorage would risk OOM.
const uploadStorage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, os.tmpdir()),
  filename: (req, file, cb) => cb(null, `vnf_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`),
});
const upload = multer({ storage: uploadStorage, limits: { fileSize: 2 * 1024 * 1024 * 1024, files: MAX_FILES_PER_UPLOAD } });
// Accept both the new multi-file field ("files") and the legacy single-file
// field ("file") so older callers keep working.
const uploadFields = upload.fields([
  { name: "files", maxCount: MAX_FILES_PER_UPLOAD },
  { name: "file", maxCount: 1 },
]);

const fmtSize = (b) => {
  if (!b) return "";
  const i = Math.floor(Math.log(b) / Math.log(1024));
  return (b / Math.pow(1024, i)).toFixed(1) + " " + ["B", "KB", "MB", "GB"][i];
};

const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

async function ensureUploadFolders(parentFolderId, folderNames, channelId, folderCache) {
  let currentParentId = parentFolderId;
  for (const name of folderNames) {
    const cacheKey = JSON.stringify([currentParentId, name]);
    let childFolderId = folderCache.get(cacheKey);
    if (!childFolderId) {
      let child = await Folder.findOne({ name, parentId: currentParentId }).lean();
      if (!child) {
        childFolderId = (Date.now().toString(36) + Math.random().toString(36).slice(2, 5)).toLowerCase();
        try {
          await Folder.create({
            name,
            folderId: childFolderId,
            parentId: currentParentId,
            channelId,
          });
        } catch (error) {
          if (error.code !== 11000) throw error;
          child = await Folder.findOne({ name, parentId: currentParentId }).lean();
          if (!child) throw error;
        }
        childFolderId = child?.folderId || childFolderId;
      } else {
        childFolderId = child.folderId;
      }
      folderCache.set(cacheKey, childFolderId);
    }
    currentParentId = childFolderId;
  }
  return currentParentId;
}

async function getSender(dc) {
  const client = getClient();
  if (!client) throw new Error("Cloud not connected");
  if (senders.get(dc)?._connected) return senders.get(dc);
  senders.delete(dc);
  const s = await client.getSender(dc);
  senders.set(dc, s);
  return s;
}

function fileInfo(msg) {
  const m = msg.media;
  let name = "file", size = 0, mime = "application/octet-stream";
  if (m?.document) {
    const d = m.document;
    size = Number(d.size);
    mime = d.mimeType || mime;
    d.attributes?.forEach((a) => {
      if (a.className === "DocumentAttributeFilename") name = a.fileName;
      else if (a.className === "DocumentAttributeVideo" && name === "file") name = `video_${msg.id}.mp4`;
      else if (a.className === "DocumentAttributeAudio" && name === "file") name = `audio_${msg.id}.mp3`;
    });
  } else if (m?.photo) {
    name = `photo_${msg.id}.jpg`;
    mime = "image/jpeg";
    m.photo.sizes?.forEach((s) => { size = Math.max(size, s.size || 0); });
  }
  return { name, size, mime };
}

function mediaIdentity(message) {
  const media = message?.media?.document || message?.media?.photo;
  return media?.id == null ? "" : `${media.className}:${media.id.toString()}`;
}

function fileHash(msg) {
  const m = msg.media;
  const raw = m?.document ? `${m.document.id}${m.document.accessHash}` : m?.photo ? `${m.photo.id}${m.photo.accessHash}` : "";
  return crypto.createHash("md5").update(raw).digest("hex").slice(0, 6);
}

async function getProps(msgId, channelId, channelAccessHash) {
  const resolvedChannel = channelAccessHash
    ? new Api.InputPeerChannel({
        channelId: bigInt(channelId),
        accessHash: bigInt(channelAccessHash),
      })
    : channelId;
  // Message IDs are only unique per-channel, so the cache key must include
  // the channel — otherwise two different channels can collide on the same
  // numeric msgId and serve each other's file metadata/bytes.
  const cacheKey = `${channelId}:${msgId}`;
  let p = metaCache.get(cacheKey);
  if (p) return p;
  const msg = await getTelegramMessage(channelId, msgId, resolvedChannel);
  if (!msg?.media) throw new Error("File not found");
  const info = fileInfo(msg), hash = fileHash(msg);
  const m = msg.media, isDoc = !!m.document, src = isDoc ? m.document : m.photo;
  p = {
    ...info, hash, dc: src.dcId, cacheKey,
    loc: isDoc
      ? new Api.InputDocumentFileLocation({ id: src.id, accessHash: src.accessHash, fileReference: src.fileReference, thumbSize: "" })
      : new Api.InputPhotoFileLocation({ id: src.id, accessHash: src.accessHash, fileReference: src.fileReference, thumbSize: src.sizes?.slice(-1)[0]?.type || "y" }),
  };
  if (metaCache.size >= 500) metaCache.delete(metaCache.keys().next().value);
  metaCache.set(cacheKey, p);
  return p;
}

async function prefetch(fileId, props, fromOff) {
  let off = fromOff, fetched = 0, sender;
  try { sender = await getSender(props.dc); } catch { return; }
  while (fetched < PREFETCH && off < props.size) {
    if (chunkCache.get(fileId, off)) { off += CHUNK; continue; }
    try {
      const r = await sender.send(new Api.upload.GetFile({ location: props.loc, offset: BigInt(off), limit: CHUNK }));
      if (r.bytes?.length) { chunkCache.set(fileId, off, Buffer.from(r.bytes)); fetched++; }
      off += CHUNK;
      await sleep(30);
    } catch (e) {
      if (e.message?.includes("FLOOD") || e.seconds) { await sleep((e.seconds || 2) * 1000); continue; }
      break;
    }
  }
}

async function streamFile(req, res, uniqueId, forceDownload = false) {
  const file = await FolderFile.findOne({ uniqueId }).lean();
  if (!file) return res.status(404).send("File not found");
  const msgId = file.messageId;
  if (!msgId) return res.status(404).send("No message ID for this file");
  const p = await getProps(msgId, file.channelId, file.channelAccessHash);
  const range = req.headers.range;
  let start = 0, end = p.size - 1;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    if (m) { start = m[1] ? +m[1] : 0; end = m[2] ? +m[2] : p.size - 1; }
  }
  if (start >= p.size) return res.status(416).set({ "Content-Range": `bytes */${p.size}` }).end();
  end = Math.min(end, p.size - 1);
  const filename = file.filename || p.name;
  const disposition = forceDownload ? `attachment; filename="${encodeURIComponent(filename)}"` : `inline; filename="${encodeURIComponent(filename)}"`;
  res.status(range ? 206 : 200).set({
    "Content-Type": p.mime, "Content-Length": end - start + 1, "Accept-Ranges": "bytes",
    "Content-Disposition": disposition, "Cache-Control": "public, max-age=31536000",
    ...(range ? { "Content-Range": `bytes ${start}-${end}/${p.size}` } : {}),
  });
  const alignedStart = Math.floor(start / CHUNK) * CHUNK;
  prefetch(p.cacheKey, p, alignedStart);
  let off = alignedStart, skip = start - off, left = end - start + 1, done = false, retries = 0;
  req.on("close", () => { done = true; });
  let sender = await getSender(p.dc);
  while (left > 0 && !done && !res.destroyed) {
    try {
      let chunk = chunkCache.get(p.cacheKey, off);
      if (!chunk) {
        const r = await sender.send(new Api.upload.GetFile({ location: p.loc, offset: BigInt(off), limit: CHUNK }));
        if (!r.bytes?.length) break;
        chunk = Buffer.from(r.bytes);
        chunkCache.set(p.cacheKey, off, chunk);
      }
      if (skip) { chunk = chunk.slice(skip); skip = 0; }
      if (chunk.length > left) chunk = chunk.slice(0, left);
      if (chunk.length && !res.destroyed) {
        const ok = res.write(chunk);
        left -= chunk.length;
        if (!ok) await new Promise((r) => {
          const t = setTimeout(r, 30000);
          res.once("drain", () => { clearTimeout(t); r(); });
        });
      }
      off += CHUNK; retries = 0;
    } catch (err) {
      if (err.message?.includes("FLOOD") || err.seconds) { await sleep((err.seconds || 2) * 1000); continue; }
      if (err.message?.includes("FILE_REFERENCE")) { metaCache.delete(p.cacheKey); return res.end(); }
      if (++retries > 5) break;
      senders.delete(p.dc);
      await sleep(1000 * retries);
      sender = await getSender(p.dc);
    }
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

// ── Public share page helper ──────────────────────────────────────────────────
function sharePageHtml(share) {
  const escHtml = (s) => s.replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
  const safeFn  = escHtml(share.filename);
  const ext     = share.filename.toLowerCase().split(".").pop();
  const videoExts = new Set(["mp4","mkv","mov","avi","webm"]);
  const audioExts = new Set(["mp3","m4a","ogg","wav"]);
  const imageExts = new Set(["jpg","jpeg","png","gif","webp"]);
  const pdfExts   = new Set(["pdf"]);
  const isVideo = videoExts.has(ext), isAudio = audioExts.has(ext);
  const isImage = imageExts.has(ext), isPdf   = pdfExts.has(ext);
  const streamUrl = `/share/stream/${share.token}`;
  const downloadUrl = `/share/download/${share.token}`;
  const fmtSz = (b) => { if (!b) return ""; if (b < 1024) return `${b} B`; if (b < 1048576) return `${(b/1024).toFixed(1)} KB`; if (b < 1073741824) return `${(b/1048576).toFixed(1)} MB`; return `${(b/1073741824).toFixed(2)} GB`; };
  const iconName = isVideo ? "fa-film" : isAudio ? "fa-music" : isImage ? "fa-image" : isPdf ? "fa-file-pdf" : "fa-file";
  let previewHtml = "";
  if (isVideo) previewHtml = `<div class="sp-player"><video id="vidP" playsinline controls style="width:100%;max-height:60vh;border-radius:8px;background:#000"><source src="${streamUrl}" type="video/mp4"></video></div>`;
  else if (isImage) previewHtml = `<div class="sp-player" style="text-align:center"><div id="imgSpin" style="padding:40px 0;color:#8b949e"><i class="fas fa-spinner fa-spin" style="font-size:32px;color:#3b82f6"></i><p style="margin-top:12px;font-size:13px">Loading…</p></div><img id="spImg" src="" style="max-width:100%;max-height:70vh;border-radius:8px;display:none;margin:0 auto"/><div id="imgErr" style="display:none;padding:40px 0;color:#f85149">Failed to load image.</div></div><script>(function(){var img=document.getElementById('spImg'),spin=document.getElementById('imgSpin'),err=document.getElementById('imgErr');img.onload=function(){spin.style.display='none';img.style.display='block';};img.onerror=function(){spin.style.display='none';err.style.display='block';};img.src='${streamUrl}';})()\u003c/script>`;
  else if (isPdf) previewHtml = `<div class="sp-player" style="flex:1"><iframe src="${streamUrl}" style="width:100%;height:70vh;border:none;border-radius:8px" title="PDF Preview"></iframe></div>`;
  else if (isAudio) previewHtml = `<div class="sp-player" style="text-align:center;padding:30px 0"><i class="fas fa-music" style="font-size:64px;color:#3b82f6;margin-bottom:24px;display:block;opacity:.8"></i><audio controls style="width:100%;max-width:480px" autoplay><source src="${streamUrl}"></audio></div>`;
  else previewHtml = `<div class="sp-player" style="text-align:center;padding:50px 0"><i class="fas fa-file" style="font-size:64px;color:#f59e0b;margin-bottom:20px;display:block;opacity:.8"></i><p style="color:#8b949e;font-size:14px;margin-bottom:24px">Preview not available for this file type.</p><a href="${downloadUrl}" download="${safeFn}"><button style="background:#3b82f6;color:#fff;border:none;border-radius:6px;padding:10px 24px;font-size:14px;cursor:pointer"><i class="fas fa-download"></i> Download File</button></a></div>`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${safeFn} — Vinnoflow Share</title><link rel="stylesheet" href="/style.css"><link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.0.0-beta3/css/all.min.css"><style>body{min-height:100vh;display:flex;flex-direction:column;align-items:center;padding:0;background:var(--bg,#0a0a0f)}.sp-wrap{width:100%;max-width:860px;margin:0 auto;padding:24px 20px 48px}.sp-brand{display:flex;align-items:center;gap:10px;margin-bottom:28px;padding-bottom:16px;border-bottom:1px solid var(--brd,#26262f)}.sp-brand-logo{font-size:18px;font-weight:700;color:var(--txt,#f4f4f5)}.sp-card{background:var(--surf,#101014);border:1px solid var(--brd,#26262f);border-radius:10px;overflow:hidden}.sp-hdr{padding:16px 20px;border-bottom:1px solid var(--brd,#26262f);display:flex;align-items:center;gap:12px;flex-wrap:wrap}.sp-icon{width:38px;height:38px;background:var(--surf-2,#17171d);border-radius:8px;display:flex;align-items:center;justify-content:center;font-size:18px;color:var(--pri,#8b5cf6);flex-shrink:0}.sp-meta{flex:1;min-width:0}.sp-fn{font-size:14px;font-weight:600;color:var(--txt,#f4f4f5);word-break:break-all}.sp-sz{font-size:12px;color:var(--txt-m,#a1a1aa);margin-top:2px}.sp-dl{background:var(--pri,#8b5cf6);color:#fff;border:none;border-radius:6px;padding:8px 16px;font-size:13px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;text-decoration:none;font-weight:500}.sp-player{padding:16px}.sp-footer{text-align:center;margin-top:32px;font-size:12px;color:var(--txt-d,#71717a)}</style></head><body><div class="sp-wrap"><div class="sp-brand"><div class="lt-icon" style="width:30px;height:30px;background:linear-gradient(135deg,#8b5cf6,#6366f1);border-radius:8px;display:flex;align-items:center;justify-content:center;color:#fff;font-size:14px"><i class="fas fa-bolt"></i></div><div class="sp-brand-logo">Vinnoflow</div><span style="font-size:12px;color:var(--txt-m,#a1a1aa);margin-left:6px">Shared File</span></div><div class="sp-card"><div class="sp-hdr"><div class="sp-icon"><i class="fas ${iconName}"></i></div><div class="sp-meta"><div class="sp-fn">${safeFn}</div>${fmtSz(share.size) ? `<div class="sp-sz">${fmtSz(share.size)}</div>` : ""}</div><a class="sp-dl" href="${downloadUrl}" download="${safeFn}"><i class="fas fa-download"></i> Download</a></div>${previewHtml}</div><div class="sp-footer">Shared via Vinnoflow · Telegram-powered cloud storage</div></div></body></html>`;
}

function sourceChatType(dialog) {
  if (dialog.isUser) return dialog.entity?.bot ? "bot" : "dm";
  if (dialog.isGroup) return "group";
  return "channel";
}

function restrictedForwardError(error) {
  const code = String(error?.errorMessage || error?.message || "");
  return /CHAT_FORWARDS_RESTRICTED|FORWARDS_RESTRICTED|MESSAGE_FORWARDS_RESTRICTED/i.test(code);
}

function getMessageThumbnail(message) {
  const thumbnails = message.media?.document?.thumbs || message.media?.photo?.sizes || [];
  return thumbnails.find(thumb => thumb.type === "m")
    || thumbnails.find(thumb => thumb.type === "y")
    || thumbnails[thumbnails.length - 1]
    || null;
}

function getProgressPercent(current, total) {
  const currentValue = Number(current?.toString?.() ?? current);
  const totalValue = Number(total?.toString?.() ?? total);
  if (!Number.isFinite(currentValue) || !Number.isFinite(totalValue) || totalValue <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((currentValue / totalValue) * 100)));
}

async function copyMediaToStorage(client, storage, message, folderId, sourcePeerId, reportProgress = () => {}) {
  const metadata = fileInfo(message);
  const token = crypto.randomBytes(16).toString("hex");
  const mediaTempPath = path.join(os.tmpdir(), `vnf_import_${token}.tmp`);
  const thumbTempPath = path.join(os.tmpdir(), `vnf_import_${token}_thumb.jpg`);
  const tempPaths = new Set([mediaTempPath, thumbTempPath]);
  const lastProgress = { download: -1, upload: -1 };
  const emitProgress = (phase, percent) => {
    const value = Math.max(0, Math.min(100, Math.round(percent)));
    if (value === 100 || value - lastProgress[phase] >= 1) {
      lastProgress[phase] = value;
      reportProgress(phase, value);
    }
  };

  try {
    emitProgress("download", 0);
    const downloadedMedia = await client.downloadMedia(message, {
      outputFile: mediaTempPath,
      progressCallback: (downloaded, total) => emitProgress("download", getProgressPercent(downloaded, total)),
    });
    const mediaPath = typeof downloadedMedia === "string" ? downloadedMedia : mediaTempPath;
    tempPaths.add(mediaPath);
    if (Buffer.isBuffer(downloadedMedia)) await fs.promises.writeFile(mediaTempPath, downloadedMedia);

    const mediaStat = await fs.promises.stat(mediaPath);
    if (!mediaStat.isFile() || mediaStat.size === 0) {
      throw new Error("Telegram returned an empty media file.");
    }
    emitProgress("download", 100);

    let thumbPath = "";
    const thumbnail = getMessageThumbnail(message);
    if (thumbnail) {
      try {
        const downloadedThumb = await client.downloadMedia(message, {
          outputFile: thumbTempPath,
          thumb: thumbnail,
        });
        const downloadedThumbPath = typeof downloadedThumb === "string" ? downloadedThumb : thumbTempPath;
        tempPaths.add(downloadedThumbPath);
        if (Buffer.isBuffer(downloadedThumb)) await fs.promises.writeFile(thumbTempPath, downloadedThumb);
        const thumbStat = await fs.promises.stat(downloadedThumbPath);
        if (thumbStat.isFile() && thumbStat.size > 0 && thumbStat.size <= 20 * 1024) {
          thumbPath = downloadedThumbPath;
        } else {
          console.warn(`[tgwebcloud] Skipping invalid or oversized source thumbnail for message ${message.id}.`);
        }
      } catch (error) {
        console.warn(`[tgwebcloud] Could not download source thumbnail for message ${message.id}: ${error.message}`);
      }
    }

    const sourceAttributes = message.media?.document?.attributes || [];
    const videoAttribute = sourceAttributes.find(attribute => attribute.className === "DocumentAttributeVideo");
    const isVideo = Boolean(videoAttribute || metadata.mime.startsWith("video/"));
    const isImage = Boolean(message.media?.photo || metadata.mime.startsWith("image/"));
    const supportsStreaming = isVideo
      && (Boolean(videoAttribute?.supportsStreaming) || /\.mp4$/i.test(metadata.name));
    const attributes = sourceAttributes
      .filter(attribute => attribute.className !== "DocumentAttributeFilename")
      .map(attribute => {
        if (attribute.className !== "DocumentAttributeVideo") return attribute;
        return new Api.DocumentAttributeVideo({
          roundMessage: attribute.roundMessage,
          supportsStreaming,
          nosound: attribute.nosound,
          duration: attribute.duration,
          w: attribute.w,
          h: attribute.h,
          preloadPrefixSize: attribute.preloadPrefixSize,
          videoStartTs: attribute.videoStartTs,
          videoCodec: attribute.videoCodec,
        });
      });
    attributes.push(new Api.DocumentAttributeFilename({ fileName: metadata.name }));

    emitProgress("upload", 0);
    const storedMessage = await client.sendFile(storage.peer, {
      file: new CustomFile(metadata.name, mediaStat.size, mediaPath),
      caption: message.message || "",
      formattingEntities: message.entities || [],
      forceDocument: !isVideo && !isImage,
      attributes,
      ...(isVideo && thumbPath ? { thumb: thumbPath } : {}),
      supportsStreaming,
      workers: 4,
      progressCallback: progress => emitProgress("upload", getProgressPercent(progress, 1)),
    });
    emitProgress("upload", 100);
    try {
      return await saveImportedFile({
        folderId,
        sourcePeerId,
        sourceMessage: message,
        storage,
        storedMessage,
      });
    } catch (error) {
      try {
        await client.deleteMessages(storage.peer, [storedMessage.id], { revoke: true });
      } catch (cleanupError) {
        console.error(`[tgwebcloud] Could not remove unindexed storage message ${storedMessage.id}: ${cleanupError.message}`);
      }
      throw error;
    }
  } finally {
    for (const tempPath of tempPaths) {
      try {
        await fs.promises.unlink(tempPath);
      } catch (error) {
        if (error.code !== "ENOENT") {
          console.error(`[tgwebcloud] Could not remove temporary import file ${tempPath}: ${error.message}`);
        }
      }
    }
  }
}

async function saveImportedFile({ folderId, sourcePeerId, sourceMessage, storage, storedMessage }) {
  if (!storedMessage?.id) throw new Error("Telegram did not return the saved message.");
  const normalizedSourcePeerId = String(sourcePeerId || "").trim();
  if (!normalizedSourcePeerId) {
    throw new Error("Telegram did not return a valid source chat ID.");
  }
  const sourceMessageId = Number(sourceMessage?.id);
  if (!Number.isSafeInteger(sourceMessageId) || sourceMessageId <= 0) {
    throw new Error("Telegram did not return a valid source message ID.");
  }
  const metadata = fileInfo(storedMessage);
  const sourceMetadata = fileInfo(sourceMessage);
  const uniqueId = Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
  await FolderFile.create({
    folderId,
    filename: sourceMetadata.name || metadata.name,
    fileId: "",
    messageId: storedMessage.id,
    channelId: storage.channelId,
    channelAccessHash: storage.accessHash,
    sourcePeerId: normalizedSourcePeerId,
    sourceMessageId,
    caption: sourceMessage.message || "",
    uniqueId,
    size: sourceMetadata.size || metadata.size,
  });
  return { filename: sourceMetadata.name || metadata.name, messageId: storedMessage.id };
}

async function importSourceMessage({ client, storage, dialog, folderId, messageId, reportMode, reportProgress }) {
  const sourcePeerId = String(dialog.id);
  const alreadyImported = await FolderFile.findOne({
    folderId,
    sourcePeerId,
    sourceMessageId: messageId,
  }).lean();
  if (alreadyImported) {
    return { alreadyImported: true, filename: alreadyImported.filename };
  }

  const [message] = await client.getMessages(dialog.inputEntity, { ids: [messageId] });
  const hasFile = message?.media instanceof Api.MessageMediaDocument || message?.media instanceof Api.MessageMediaPhoto;
  if (!hasFile) throw new Error("This Telegram message does not contain an importable file.");

  let saved;
  const copyToStorage = async () => {
    reportMode("copy");
    return copyMediaToStorage(
      client,
      storage,
      message,
      folderId,
      sourcePeerId,
      reportProgress,
    );
  };

  if (message.noforwards || dialog.entity?.noforwards) {
    saved = await copyToStorage();
  } else {
    reportMode("forward");
    try {
      const recentBefore = await client.getMessages(storage.peer, { limit: 20 });
      const previousMessageIds = new Set(recentBefore.map(item => item.id));
      const forwarded = await client.forwardMessages(storage.peer, {
        messages: message.id,
        fromPeer: dialog.inputEntity,
        dropAuthor: true,
      });
      let storedMessage = Array.isArray(forwarded)
        ? forwarded.find(item => item?.id)
        : forwarded?.id ? forwarded : null;
      if (!storedMessage) {
        const sourceMediaIdentity = mediaIdentity(message);
        const recentAfter = await client.getMessages(storage.peer, { limit: 30 });
        storedMessage = recentAfter.find(item =>
          !previousMessageIds.has(item.id) && mediaIdentity(item) === sourceMediaIdentity
        );
      }
      saved = await saveImportedFile({
        folderId,
        sourcePeerId,
        sourceMessage: message,
        storage,
        storedMessage,
      });
    } catch (error) {
      if (!restrictedForwardError(error)) throw error;
      saved = await copyToStorage();
    }
  }

  return { ...saved, alreadyImported: false };
}

// ── initRoutes: called from index.js AFTER mounting all other routes ───────────
export async function initRoutes() {
  const app = await getApp();

  app.post("/cloud/auth/send-code", authMiddleware, async (req, res) => {
    try {
      const result = await requestTelegramCode(req.sessionID, req.body?.phoneNumber);
      res.json(result);
    } catch (error) {
      console.error("[tgwebcloud] Send login code failed:", error.message);
      res.status(400).json({ ok: false, error: error.message });
    }
  });

  app.post("/cloud/auth/verify-code", authMiddleware, async (req, res) => {
    try {
      res.json(await verifyTelegramCode(req.sessionID, req.body?.code));
    } catch (error) {
      console.error("[tgwebcloud] Verify login code failed:", error.message);
      res.status(400).json({ ok: false, error: error.message });
    }
  });

  app.post("/cloud/auth/verify-password", authMiddleware, async (req, res) => {
    try {
      res.json(await verifyTelegramPassword(req.sessionID, req.body?.password));
    } catch (error) {
      console.error("[tgwebcloud] Verify 2FA password failed:", error.message);
      res.status(400).json({ ok: false, error: error.message });
    }
  });

  app.post("/cloud/auth/ensure-storage-channel", authMiddleware, wrap(async (_req, res) => {
    const channel = await getStorageChannel(getClient(), true);
    res.json({ ok: true, storageChannel: channel.channelId });
  }));

  app.get("/api/cloud/source-chats", authMiddleware, wrap(async (req, res) => {
    const client = getClient();
    if (!client) return res.status(503).json({ ok: false, error: "Connect Telegram first." });
    const settings = await Settings.findOne({}).lean();
    const cursor = String(req.query.cursor || "");
    if (cursor && !dialogPageCursors.has(cursor)) {
      return res.status(400).json({ ok: false, error: "Chat list expired. Close and reopen the importer." });
    }
    const page = await getSourceDialogPage(client, cursor, settings?.telegram?.storageChannelId);
    if (!page) return res.status(400).json({ ok: false, error: "Chat list expired. Close and reopen the importer." });
    res.json({ ok: true, ...page });
  }));

  app.get("/api/cloud/source-chats/:peerId/photo", authMiddleware, wrap(async (req, res) => {
    const client = getClient();
    if (!client) return res.status(503).json({ ok: false, error: "Connect Telegram first." });
    const dialog = getCachedSourceDialog(req.params.peerId);
    if (!dialog?.entity?.photo) return res.status(404).end();
    const photo = await client.downloadProfilePhoto(dialog.entity, { isBig: false });
    if (!photo?.length) return res.status(404).end();
    res.set({ "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=3600" }).send(photo);
  }));

  app.get("/api/cloud/source-chats/:peerId/messages", authMiddleware, wrap(async (req, res) => {
    const client = getClient();
    if (!client) return res.status(503).json({ ok: false, error: "Connect Telegram first." });
    const dialog = getCachedSourceDialog(req.params.peerId);
    if (!dialog) return res.status(409).json({ ok: false, error: "Chat list expired. Close and reopen the importer." });
    const folderId = String(req.query.folderId || "");
    const folder = folderId ? await Folder.findOne({ folderId }).lean() : null;
    if (!folder) return res.status(400).json({ ok: false, error: "A valid Vinnoflow folder is required." });
    const offsetId = Number(req.query.offsetId || 0);
    if (!Number.isSafeInteger(offsetId) || offsetId < 0) {
      return res.status(400).json({ ok: false, error: "Invalid message page cursor." });
    }
    const page = await client.getMessages(dialog.inputEntity, {
      limit: MESSAGE_PAGE_SIZE,
      offsetId,
    });
    const sourcePeerId = String(dialog.id);
    const pageMessageIds = page
      .map(message => Number(message.id))
      .filter(messageId => Number.isSafeInteger(messageId) && messageId > 0);
    const importedFiles = page.length
      ? await FolderFile.find({
          folderId,
          sourceMessageId: {
            $in: pageMessageIds.flatMap(messageId => [messageId, String(messageId)]),
          },
        }).lean()
      : [];
    const importedMessageIds = new Set(importedFiles
      .filter(file => String(file.sourcePeerId) === sourcePeerId)
      .map(file => Number(file.sourceMessageId))
      .filter(messageId => Number.isSafeInteger(messageId) && messageId > 0));
    const chatType = sourceChatType(dialog);
    const files = page
      .filter(message => message.media instanceof Api.MessageMediaDocument || message.media instanceof Api.MessageMediaPhoto)
      .map(message => ({
        id: message.id,
        filename: fileInfo(message).name,
        size: fileInfo(message).size,
        date: message.date,
        caption: message.message || "",
        protected: Boolean(message.noforwards || dialog.entity?.noforwards),
        chatType,
        imported: importedMessageIds.has(message.id),
      }));
    const lastMessage = page[page.length - 1];
    res.json({
      ok: true,
      messages: files,
      hasMore: page.length === MESSAGE_PAGE_SIZE && Boolean(lastMessage?.id),
      nextOffsetId: lastMessage?.id || 0,
    });
  }));

  app.post("/cloud/import", authMiddleware, async (req, res) => {
    try {
      const { folderId, peerId } = req.body || {};
      const requestedIds = Array.isArray(req.body?.messageIds)
        ? req.body.messageIds
        : req.body?.messageId !== undefined ? [req.body.messageId] : [];
      const parsedIds = requestedIds.map(Number);
      const messageIds = [...new Set(parsedIds)];
      if (
        !folderId
        || !peerId
        || !messageIds.length
        || messageIds.length > 20
        || parsedIds.some(id => !Number.isSafeInteger(id) || id <= 0)
      ) {
        return res.status(400).json({ ok: false, error: "A folder, source chat, and 1–20 valid messages are required." });
      }

      const client = getClient();
      if (!client) return res.status(503).json({ ok: false, error: "Connect Telegram first." });
      const folder = await Folder.findOne({ folderId }).lean();
      if (!folder) return res.status(404).json({ ok: false, error: "Vinnoflow folder was not found." });
      const dialog = getCachedSourceDialog(peerId);
      if (!dialog) return res.status(409).json({ ok: false, error: "Chat list expired. Close and reopen the importer." });
      const storage = await getStorageChannel(client, true);

      res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
      res.setHeader("Cache-Control", "no-cache");
      res.setHeader("Connection", "keep-alive");
      res.setHeader("X-Accel-Buffering", "no");
      if (res.flushHeaders) res.flushHeaders();
      const sendProgress = data => {
        try {
          if (!res.writableEnded) res.write(`data: ${JSON.stringify(data)}\n\n`);
        } catch (error) {
          console.warn("[tgwebcloud] Could not write import progress:", error.message);
        }
      };

      let successCount = 0;
      const failures = [];
      for (let index = 0; index < messageIds.length; index++) {
        const messageId = messageIds[index];
        sendProgress({ phase: "file_start", messageId, index, total: messageIds.length });
        try {
          const result = await importSourceMessage({
            client,
            storage,
            dialog,
            folderId,
            messageId,
            reportMode: mode => sendProgress({ phase: "file_mode", messageId, mode }),
            reportProgress: (stage, percent) => sendProgress({
              phase: "file_progress",
              messageId,
              stage,
              percent,
            }),
          });
          successCount++;
          sendProgress({
            phase: "file_complete",
            messageId,
            filename: result.filename,
            alreadyImported: Boolean(result.alreadyImported),
          });
        } catch (error) {
          console.error(`[tgwebcloud] Import failed for source message ${messageId}:`, error.message);
          failures.push({ messageId, error: error.message || "Could not import this Telegram file." });
          sendProgress({
            phase: "file_error",
            messageId,
            error: error.message || "Could not import this Telegram file.",
          });
        }
      }
      sendProgress({
        phase: "batch_complete",
        total: messageIds.length,
        successCount,
        failedCount: failures.length,
        failures,
      });
      res.end();
    } catch (error) {
      console.error("[tgwebcloud] Telegram import request failed:", error.stack || error);
      if (res.headersSent) {
        if (!res.writableEnded) res.end();
        return;
      }
      res.status(500).json({ ok: false, error: error.message || "Could not import Telegram files." });
    }
  });

  // ── GET /api/cloud/folders ─────────────────────────────────────────────────
  app.get("/api/cloud/folders", authMiddleware, wrap(async (req, res) => {
    const folders = await Folder.find({ parentId: null }).lean();
    const doc = await Settings.findOne({}).lean();
    res.json({
      ok: true,
      folders,
      storageReady: Boolean(doc?.telegram?.storageChannelId && doc?.telegram?.storageChannelAccessHash),
    });
  }));

  // ── GET /api/cloud/folder-data/* ──────────────────────────────────────────
  app.get("/api/cloud/folder-data/*", authMiddleware, wrap(async (req, res) => {
    const segs = req.params[0].split("/").filter(Boolean);
    let cur = null;
    for (const seg of segs) {
      cur = await Folder.findOne({ name: decodeURIComponent(seg), parentId: cur ? cur.folderId : null });
      if (!cur) return res.status(404).json({ ok: false, error: `Folder not found: ${seg}` });
    }
    const requestedPage = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const pageSize = 20;
    const filesTotal = await FolderFile.countDocuments({ folderId: cur.folderId });
    const totalPages = Math.max(1, Math.ceil(filesTotal / pageSize));
    const page = Math.min(requestedPage, totalPages);
    const [files, subfolders, allFolders] = await Promise.all([
      FolderFile.find({ folderId: cur.folderId })
        .sort({ filename: 1, uniqueId: 1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .lean(),
      Folder.find({ parentId: cur.folderId }).lean(),
      Folder.find({}, "name folderId").lean(),
    ]);
    const visualFiles = files.filter(file =>
      /\.(mp4|m4v|mkv|mov|avi|webm|ogv|mpeg|mpg|3gp|wmv|flv|ts|mts|m2ts|jpg|jpeg|png|gif|webp|bmp|avif|apng|svg|ico|tif|tiff|heic|heif|jxl)$/i.test(file.filename || "")
    );
    if (visualFiles.length) {
      prefetchTelegramMessages(visualFiles).catch(error => {
        console.warn("[tgwebcloud] Thumbnail message prefetch failed:", error.message);
      });
    }
    const breadcrumb = [{ label: "Cloud", url: "/cloud" }];
    let bPath = "";
    segs.forEach((s, i) => {
      bPath += (i ? "/" : "") + s;
      breadcrumb.push({ label: decodeURIComponent(s), url: `/cloud/folder/${bPath}`, last: i === segs.length - 1 });
    });
    res.json({
      ok: true,
      folder: cur,
      subfolders,
      files,
      filesTotal,
      page,
      pageSize,
      totalPages,
      breadcrumb,
      allFolders,
    });
  }));

  // ── POST /cloud/folder ─────────────────────────────────────────────────────
  app.post("/cloud/folder", authMiddleware, wrap(async (req, res) => {
    const { name, parentId } = req.body;
    if (!name) return res.json({ ok: false, error: "Folder name required" });
    const storage = await getStorageChannel(getClient(), true);
    const folderId = (Date.now().toString(36) + Math.random().toString(36).slice(2, 5)).toLowerCase();
    await Folder.create({ name, folderId, parentId: parentId || null, channelId: storage.channelId });
    res.json({ ok: true, folderId });
  }));

  // ── POST /cloud/folder/rename ──────────────────────────────────────────────
  app.post("/cloud/folder/rename", authMiddleware, wrap(async (req, res) => {
    const { folderId, newName } = req.body;
    if (!folderId || !newName) return res.json({ ok: false, error: "folderId and newName required" });
    await Folder.updateOne({ folderId }, { name: newName });
    res.json({ ok: true });
  }));

  // ── POST /cloud/folder/:name/delete ───────────────────────────────────────
  app.post("/cloud/folder/:name/delete", authMiddleware, wrap(async (req, res) => {
    const name = decodeURIComponent(req.params.name);
    const folder = await Folder.findOne({ name, parentId: null });
    if (folder) {
      await FolderFile.deleteMany({ folderId: folder.folderId });
      await Folder.deleteOne({ _id: folder._id });
    }
    res.json({ ok: true });
  }));

  // ── POST /cloud/folder/delete ──────────────────────────────────────────────
  app.post("/cloud/folder/delete", authMiddleware, wrap(async (req, res) => {
    const { folderId } = req.body;
    if (!folderId) return res.json({ ok: false, error: "folderId required" });
    await FolderFile.deleteMany({ folderId });
    await Folder.deleteOne({ folderId });
    res.json({ ok: true });
  }));

  // ── POST /cloud/file/rename ────────────────────────────────────────────────
  // Uses uniqueId as the stable identifier (fileId may be empty for uploaded files)
  app.post("/cloud/file/rename", authMiddleware, wrap(async (req, res) => {
    const { uniqueId, newFilename } = req.body;
    if (!uniqueId || !newFilename) return res.json({ ok: false, error: "uniqueId and newFilename required" });
    await FolderFile.updateOne({ uniqueId }, { filename: newFilename });
    res.json({ ok: true });
  }));

  // ── POST /cloud/file/move ──────────────────────────────────────────────────
  app.post("/cloud/file/move", authMiddleware, wrap(async (req, res) => {
    const { uniqueId, newFolderId } = req.body;
    if (!uniqueId || !newFolderId) return res.json({ ok: false, error: "uniqueId and newFolderId required" });
    await FolderFile.updateOne({ uniqueId }, { folderId: newFolderId });
    res.json({ ok: true });
  }));

  // ── POST /cloud/file/delete ────────────────────────────────────────────────
  app.post("/cloud/file/delete", authMiddleware, wrap(async (req, res) => {
    const { uniqueId } = req.body;
    if (!uniqueId) return res.json({ ok: false, error: "uniqueId required" });
    await FolderFile.deleteOne({ uniqueId });
    res.json({ ok: true });
  }));

  // ── POST /cloud/upload — accepts one or many files in a single request ────
  app.post("/cloud/upload", authMiddleware, (req, res, next) => {
    uploadFields(req, res, (err) => {
      if (err) {
        // Multer errors (too many files, oversized file, bad field, etc.)
        // happen before our handler runs — surface them the same way the
        // handler reports errors so the frontend always gets a clear signal.
        console.error("Upload middleware error:", err.message);
        res.status(400).json({ phase: "error", message: err.message || "Upload failed" });
        return;
      }
      next();
    });
  }, async (req, res) => {
    res.setHeader("Content-Type", "text/event-stream");
    res.setHeader("Cache-Control", "no-cache");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    if (res.flushHeaders) res.flushHeaders();
    const sendProgress = (data) => { try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch (_) {} };
    const formatBytes = (bytes) => {
      if (!bytes) return "0 B";
      if (bytes < 1024) return bytes + " B";
      if (bytes < 1048576) return (bytes / 1024).toFixed(1) + " KB";
      if (bytes < 1073741824) return (bytes / 1048576).toFixed(1) + " MB";
      return (bytes / 1073741824).toFixed(2) + " GB";
    };
    // Normalize files from both possible fields into one flat list; clean up
    // any written temp files if we bail out before the main loop takes over.
    const files = [...(req.files?.files || []), ...(req.files?.file || [])];
    const cleanupAll = () => { for (const f of files) { try { fs.unlinkSync(f.path); } catch {} } };
    try {
      const client = getClient();
      if (!client) { sendProgress({ phase: "error", message: "Cloud not connected." }); cleanupAll(); return res.end(); }
      const { folderId } = req.body;
      if (!files.length || !folderId) { sendProgress({ phase: "error", message: "Missing file(s) or folderId" }); cleanupAll(); return res.end(); }
      const pathField = req.body.relativePaths;
      const relativePaths = pathField === undefined
        ? files.map(() => "")
        : Array.isArray(pathField) ? pathField : [pathField];
      if (relativePaths.length !== files.length) throw new Error("Upload paths do not match the selected files.");
      const uploadEntries = files.map((file, index) => ({
        file,
        ...parseUploadRelativePath(relativePaths[index], file.originalname),
      }));

      const folder = await Folder.findOne({ folderId }).lean();
      if (!folder) { sendProgress({ phase: "error", message: "Folder not found" }); cleanupAll(); return res.end(); }
      const storage = await getStorageChannel(client, true);
      const targetChannel = storage.peer;
      const folderCache = new Map();

      const totalFiles = files.length;
      let successCount = 0;
      const failures = [];

      for (let i = 0; i < files.length; i++) {
        const { file, folderSegments, displayPath } = uploadEntries[i];
        const fileName = file.originalname, totalSize = file.size;
        const fileMeta = { fileName: displayPath, fileIndex: i, totalFiles };

        sendProgress({ phase: "server_done", ...fileMeta, uploaded: formatBytes(totalSize), total: formatBytes(totalSize) });
        sendProgress({ phase: "telegram_progress", ...fileMeta, percent: 0, uploaded: "0 B", total: formatBytes(totalSize) });

        // Multer's diskStorage already wrote this file to a temp path on
        // disk — CustomFile reads directly from the path without extra buffering.
        const tmpPath = file.path;

        let lastProgress = 0;
        try {
          const destinationFolderId = await ensureUploadFolders(
            folderId,
            folderSegments,
            storage.channelId,
            folderCache,
          );
          const customFile = new CustomFile(fileName, totalSize, tmpPath);
          const uploadedFile = await client.uploadFile({
            file: customFile, workers: 4,
            onProgress: (progress) => {
              const pct = Math.min(99, Math.round(progress * 100));
              if (pct - lastProgress >= 1 || pct === 99) {
                lastProgress = pct;
                sendProgress({ phase: "telegram_progress", ...fileMeta, percent: pct, uploaded: formatBytes(Math.round(totalSize * progress)), total: formatBytes(totalSize) });
              }
            },
          });
          const msg = await client.sendFile(targetChannel, { file: uploadedFile, caption: fileName, forceDocument: true });
          const uniqueId = Math.random().toString(36).slice(2, 9) + Date.now().toString(36);
          await FolderFile.create({
            folderId: destinationFolderId,
            filename: fileName,
            fileId: "",
            messageId: msg.id,
            channelId: storage.channelId,
            channelAccessHash: storage.accessHash,
            uniqueId,
            size: totalSize,
          });
          sendProgress({ phase: "telegram_progress", ...fileMeta, percent: 100, uploaded: formatBytes(totalSize), total: formatBytes(totalSize) });
          sendProgress({ phase: "file_complete", ...fileMeta });
          successCount++;
        } catch (fileErr) {
          console.error(`Upload error (file ${i + 1}/${totalFiles}, ${fileName}):`, fileErr.message);
          failures.push(displayPath);
          sendProgress({ phase: "file_error", ...fileMeta, message: fileErr.message });
        } finally {
          // Always clean up temp file regardless of success or failure
          try { fs.unlinkSync(tmpPath); } catch {}
        }
      }

      if (successCount > 0) {
        sendProgress({ phase: "complete", totalFiles, successCount, failedCount: failures.length, failures });
      } else {
        sendProgress({ phase: "error", message: failures.length ? `All ${failures.length} file(s) failed to upload.` : "Upload failed." });
      }
      res.end();
    } catch (err) {
      console.error("Upload error:", err.message);
      sendProgress({ phase: "error", message: err.message });
      // Any files not yet reached (or already cleaned up) by the per-file
      // loop's own finally block are removed here so an early failure
      // (e.g. folder lookup, config) never leaves temp files on disk.
      cleanupAll();
      res.end();
    }
  });

  // ── GET /stream/:uniqueId ──────────────────────────────────────────────────
  app.get("/stream/:uniqueId", authMiddleware, wrap(async (req, res) => {
    try { await streamFile(req, res, req.params.uniqueId, false); }
    catch (err) { console.error("Stream:", err.message); if (!res.headersSent) res.status(500).send(err.message); else if (!res.writableEnded) res.end(); }
  }));

  // ── GET /download/:filename ────────────────────────────────────────────────
  app.get("/download/:filename", authMiddleware, wrap(async (req, res) => {
    const uniqueId = req.query.uniqueId;
    if (!uniqueId) return res.status(400).send("Missing uniqueId");
    try { await streamFile(req, res, uniqueId, true); }
    catch (err) { console.error("Download:", err.message); if (!res.headersSent) res.status(500).send(err.message); else if (!res.writableEnded) res.end(); }
  }));

  // ── GET /api/thumb-url ─────────────────────────────────────────────────────
  app.get("/api/thumb-url", authMiddleware, wrap(async (req, res) => {
    const { thumbId } = req.query;
    if (!thumbId) return res.status(400).json({ error: "Missing thumbId" });
    const file = await FolderFile.findOne({ uniqueId: thumbId }).lean();
    if (file) return res.json({ url: `/stream/${thumbId}` });
    return res.status(404).json({ error: "Thumb not found" });
  }));

  app.get("/api/cloud/file/:uniqueId/thumbnail", authMiddleware, wrap(async (req, res) => {
    const file = await FolderFile.findOne({ uniqueId: req.params.uniqueId }).lean();
    if (!file?.messageId || !file.channelId) return res.status(404).end();

    const client = getClient();
    if (!client) return res.status(503).json({ error: "Cloud not connected." });
    const channel = file.channelAccessHash
      ? new Api.InputPeerChannel({
          channelId: bigInt(file.channelId),
          accessHash: bigInt(file.channelAccessHash),
        })
      : file.channelId;
    const message = await getTelegramMessage(file.channelId, file.messageId, channel);
    const thumbnails = message?.media?.document?.thumbs || message?.media?.photo?.sizes || [];
    const thumbnail = thumbnails.find(item => item.type === "m") || thumbnails[0];
    if (!thumbnail) return res.status(404).end();

    const image = await client.downloadMedia(message, { thumb: thumbnail });
    if (!image?.length) return res.status(404).end();
    res.set({
      "Content-Type": "image/jpeg",
      "Cache-Control": "private, max-age=86400",
    }).send(image);
  }));

  // ── POST /cloud/share ──────────────────────────────────────────────────────
  app.post("/cloud/share", authMiddleware, async (req, res) => {
    try {
      const { uniqueId } = req.body;
      if (!uniqueId) return res.status(400).json({ error: "Missing uniqueId" });
      const file = await FolderFile.findOne({ uniqueId }).lean();
      if (!file) return res.status(404).json({ error: "File not found" });
      if (!file.messageId || !file.channelId) {
        return res.status(409).json({ error: "This file is missing its Telegram storage reference and cannot be shared." });
      }
      let share = await ShareLink.findOne({ uniqueId }).lean();
      if (!share) {
        const token = crypto.randomBytes(20).toString("hex");
        share = await ShareLink.create({ token, uniqueId: file.uniqueId, filename: file.filename, size: file.size });
      }
      res.json({ token: share.token, url: `/share/${share.token}` });
    } catch (err) { console.error("Share create:", err.message); res.status(500).json({ error: "Server error" }); }
  });

  // ── GET /cloud/setup-status ────────────────────────────────────────────────
  app.get("/cloud/setup-status", authMiddleware, wrap(async (_req, res) => {
    const doc = await Settings.findOne({}).lean();
    res.json({
      configured: Boolean(
        (doc?.telegram?.apiId || getConfig().API_ID) &&
        (doc?.telegram?.apiHash || getConfig().API_HASH),
      ),
      connected: Boolean(_client),
      phoneNumber: doc?.telegram?.phoneNumber || "",
      storageReady: Boolean(doc?.telegram?.storageChannelId && doc?.telegram?.storageChannelAccessHash),
    });
  }));

  // ── GET /share/stream/:token ───────────────────────────────────────────────
  app.get("/share/stream/:token", wrap(async (req, res) => {
    const share = await ShareLink.findOne({ token: req.params.token }).lean();
    if (!share) return res.status(404).send("Share link not found");
    try { await streamFile(req, res, share.uniqueId, false); }
    catch (err) { console.error("Share stream:", err.message); if (!res.headersSent) res.status(500).send(err.message); else if (!res.writableEnded) res.end(); }
  }));

  // ── GET /share/download/:token ─────────────────────────────────────────────
  app.get("/share/download/:token", wrap(async (req, res) => {
    const share = await ShareLink.findOne({ token: req.params.token }).lean();
    if (!share) return res.status(404).send("Share link not found");
    try { await streamFile(req, res, share.uniqueId, true); }
    catch (err) { console.error("Share download:", err.message); if (!res.headersSent) res.status(500).send(err.message); else if (!res.writableEnded) res.end(); }
  }));

  // ── GET /share/:token ──────────────────────────────────────────────────────
  app.get("/share/:token", wrap(async (req, res) => {
    const share = await ShareLink.findOne({ token: req.params.token }).lean();
    if (!share) return res.status(404).send(`<!DOCTYPE html><html><head><meta charset="UTF-8"><title>Not Found</title></head><body style="display:flex;align-items:center;justify-content:center;min-height:100vh;background:#0a0a0f;color:#a1a1aa;font-family:system-ui"><div style="text-align:center"><div style="font-size:3rem;margin-bottom:1rem">🔗</div><h2 style="color:#f4f4f5;margin-bottom:.5rem">Link Not Found</h2><p>This share link is invalid or has been removed.</p></div></body></html>`);
    res.send(sharePageHtml(share));
  }));

  // ── Cleanup interval ───────────────────────────────────────────────────────
  setInterval(() => {
    for (const [dc, s] of senders) if (!s._connected) senders.delete(dc);
    const now = Date.now();
    for (const [k, v] of chunkCache.data) if (now - v.ts > chunkCache.maxAge) chunkCache.data.delete(k);
  }, 30000);

  await initClient();
  console.log("[tgwebcloud] All routes registered");
}
