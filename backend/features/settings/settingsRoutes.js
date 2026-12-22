// features/settings/settingsRoutes.js
import express from 'express';
import bcrypt from 'bcrypt';
import { connectDB, isConnected, isMongoSelected } from '../../config/db.js';
import { writeEnvValues, refreshConfigFromDB } from '../../config/vars.js';
import { Settings } from './Models/SettingsModel.js';
import authMiddleware from '../../auth/auth.js';
import { getAccount, updateAccount, syncLocalAccountToDatabase } from '../../auth/accounts.js';
import { migrateLocalData } from '../../config/localStore.js';

const router = express.Router();

async function getSettings() {
  let doc = await Settings.findOne({});
  if (!doc) doc = await Settings.create({});
  return doc;
}

async function restoreUserTelegram() {
  try {
    const { initClient } = await import('../tgcloud/tgwebcloud.js');
    return await initClient();
  } catch (e) {
    console.warn('[settings] Telegram session restore failed:', e.message);
    return null;
  }
}

// ── DATABASE ROUTES ───────────────────────────────────────────────────────────

// POST /setup/connect-db
router.post('/connect-db', authMiddleware, async (req, res) => {
  const { uri } = req.body || {};
  if (typeof uri !== 'string' || !uri.trim()) return res.json({ ok: false, error: 'URI required' });
  const result = await connectDB(uri.trim());
  if (!result.ok) return res.json({ ok: false, error: result.error });
  try {
    await migrateLocalData(uri.trim());
    await syncLocalAccountToDatabase();
  } catch (error) {
    const { disconnectDB } = await import('../../config/db.js');
    await disconnectDB();
    return res.status(409).json({ ok: false, error: error.message });
  }
  writeEnvValues({ MONGO_URI: uri.trim() });
  try {
    const existing = await Settings.findOne({});
    if (!existing) await Settings.create({});
  } catch (e) { console.warn('[setup] settings doc create failed:', e.message); }
  await refreshConfigFromDB();
  const telegramClient = await restoreUserTelegram();
  res.json({ ok: true, telegramConnected: Boolean(telegramClient) });
});

// ── PROFILE ROUTES (auth required) ───────────────────────────────────────────

// POST /profile/update
router.post('/update', authMiddleware, async (req, res) => {
  const { displayName, email, avatarBase64 } = req.body || {};
  if (!displayName || !email) return res.json({ ok: false, error: 'Name and email required' });
  try {
    const doc = await getSettings();
    doc.admin.displayName = displayName.trim();
    doc.admin.email       = email.toLowerCase().trim();
    if (avatarBase64) doc.admin.avatarUrl = avatarBase64;
    await doc.save();
    await updateAccount({ displayName: displayName.trim(), email: email.toLowerCase().trim(), ...(avatarBase64 ? { avatarUrl: avatarBase64 } : {}) });
    writeEnvValues({ EMAIL: email });
    await refreshConfigFromDB();
    res.json({ ok: true });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// POST /profile/change-password
router.post('/change-password', authMiddleware, async (req, res) => {
  const { current, newPassword } = req.body || {};
  if (!current || !newPassword) return res.json({ ok: false, error: 'All fields required' });
  if (newPassword.length < 8) return res.json({ ok: false, error: 'Password must be ≥ 8 chars' });
  try {
    const account = await getAccount();
    if (account) {
      const currentMatches = await bcrypt.compare(current, account.passwordHash);
      if (!currentMatches) return res.json({ ok: false, error: 'Current password is incorrect' });
      await updateAccount({ passwordHash: await bcrypt.hash(newPassword, 12) });
      return res.json({ ok: true });
    }
    const doc = await getSettings();
    if (!doc.admin?.passwordHash) return res.json({ ok: false, error: 'No password set in DB' });
    const ok = await bcrypt.compare(current, doc.admin.passwordHash);
    if (!ok) return res.json({ ok: false, error: 'Current password is incorrect' });
    doc.admin.passwordHash = await bcrypt.hash(newPassword, 12);
    await doc.save();
    await refreshConfigFromDB();
    res.json({ ok: true });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// GET /profile/get-telegram-creds
router.get('/get-telegram-creds', authMiddleware, async (req, res) => {
  try {
    const doc = await getSettings();
    const { getClient } = await import('../tgcloud/tgwebcloud.js');
    res.json({
      ok: true,
      connected:   Boolean(getClient()),
      phoneNumber: doc.telegram?.phoneNumber || '',
      storageChannel: doc.telegram?.storageChannelId || '',
    });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

// GET /profile/settings-data  — return current settings as JSON for React UI
router.get('/settings-data', authMiddleware, async (req, res) => {
  try {
    const doc = await getSettings();
    const account = await getAccount();
    res.json({
      ok: true,
      admin: {
        displayName: account?.displayName || doc.admin?.displayName || '',
        email:       account?.email || doc.admin?.email || '',
        avatarUrl:   account?.avatarUrl || doc.admin?.avatarUrl || '',
      },
      telegram: {
        connected:   doc.telegram?.connected   || false,
      },
    });
  } catch (e) { res.json({ ok: false, error: e.message }); }
});

router.get('/database-status', authMiddleware, (_req, res) => {
  res.json({
    connected: isConnected(),
    configured: isMongoSelected(),
    provider: isConnected() ? 'MongoDB' : isMongoSelected() ? 'MongoDB disconnected' : 'Local storage',
  });
});

export default router;
