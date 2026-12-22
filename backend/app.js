// app.js
import express from 'express';
import session from 'express-session';
import path from 'path';
import { fileURLToPath } from 'url';
import bcrypt from 'bcrypt';
import { getConfig, getEnvironmentCredentials } from './config/vars.js';
import { isConnected, isMongoSelected } from './config/db.js';
import {
  createAccount,
  getAccount,
  getDatabaseAccount,
  getLocalAccount,
  syncLocalAccountToDatabase,
} from './auth/accounts.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const app = express();

// ── Body parsers ──────────────────────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true }));

// ── Serve React build ─────────────────────────────────────────────────────────
const frontendDist = path.join(__dirname, '../frontend/dist');
app.use(express.static(frontendDist));

// ── Serve public assets (style.css for share pages, etc.) ────────────────────
app.use(express.static(path.join(__dirname, 'public')));

// ── Session ───────────────────────────────────────────────────────────────────
const SESSION_SECRET = getConfig().SESSION_SECRET || 'nexPanel_fallback_$$';
app.use(session({
  secret: SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: { secure: false, httpOnly: true, maxAge: 7 * 24 * 60 * 60 * 1000 },
}));

// ── In-memory setup cache ─────────────────────────────────────────────────────
let _setupComplete = false;

export function markSetupComplete() {
  _setupComplete = true;
  console.log('[app] Setup marked complete');
}

export async function checkSetupStatus() {
  if (await getAccount()) return true;
  if (!isConnected()) return false;
  try {
    const { Settings } = await import('./features/settings/Models/SettingsModel.js');
    const doc = await Settings.findOne({}).lean();
    _setupComplete = Boolean(doc?.admin?.email && doc?.admin?.passwordHash);
    return _setupComplete;
  } catch { return false; }
}

// ── Auth helper ───────────────────────────────────────────────────────────────
export function requireAuth(req, res, next) {
  if (req.session?.auth === true) return next();
  return res.status(401).json({ error: 'Unauthorized' });
}

// ── GET /api/me ───────────────────────────────────────────────────────────────
app.get('/api/me', async (req, res) => {
  if (!req.session?.auth) return res.json({ authenticated: false });
  try {
    const account = await getAccount();
    if (account) {
      return res.json({
        authenticated: true,
        user: {
          displayName: account.displayName || 'Admin',
          email: account.email || '',
          avatarUrl: account.avatarUrl || '',
        },
      });
    }
    let user = { displayName: 'Admin', email: '', avatarUrl: '' };
    if (isConnected()) {
      const { Settings } = await import('./features/settings/Models/SettingsModel.js');
      const doc = await Settings.findOne({}).lean();
      if (doc?.admin) {
        user = {
          displayName: doc.admin.displayName || 'Admin',
          email:       doc.admin.email       || '',
          avatarUrl:   doc.admin.avatarUrl   || '',
        };
      }
    }
    res.json({ authenticated: true, user });
  } catch {
    res.json({ authenticated: true, user: { displayName: 'Admin', email: '', avatarUrl: '' } });
  }
});

// ── GET /api/setup/status ─────────────────────────────────────────────────────
app.get('/api/setup/status', async (req, res) => {
  const dbConnected = isConnected();
  try {
    const setupComplete = Boolean(await getAccount()) || await checkSetupStatus();
    res.json({ dbConnected, setupComplete });
  } catch (error) {
    res.status(503).json({ dbConnected, setupComplete: false, error: error.message });
  }
});

// ── POST /register ────────────────────────────────────────────────────────────
app.post('/register', async (req, res) => {
  const { email, password, confirmPassword } = req.body || {};
  const normalizedEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
  if (!normalizedEmail || typeof password !== 'string' || typeof confirmPassword !== 'string')
    return res.status(400).json({ ok: false, error: 'Email, password, and confirmation are required' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail))
    return res.status(400).json({ ok: false, error: 'Enter a valid email address' });
  if (isMongoSelected() && !isConnected())
    return res.status(503).json({ ok: false, error: 'MongoDB is configured but not connected. Check the MongoDB URI and network access.' });
  const environmentCredentials = getEnvironmentCredentials();
  if (await checkSetupStatus() || (environmentCredentials.email && environmentCredentials.password))
    return res.status(409).json({ ok: false, error: 'An account already exists. Please sign in.' });
  if (password.length < 8)
    return res.status(400).json({ ok: false, error: 'Password must be at least 8 characters' });
  if (password !== confirmPassword)
    return res.status(400).json({ ok: false, error: 'Passwords do not match' });
  try {
    const account = await createAccount({
      email: normalizedEmail,
      passwordHash: await bcrypt.hash(password, 12),
    });
    if (!account)
      return res.status(409).json({ ok: false, error: 'An account already exists' });
    req.session.auth = true;
    req.session.save(error => {
      if (error) return res.status(500).json({ ok: false, error: 'Session error' });
      res.json({ ok: true });
    });
  } catch (error) {
    console.error('[register]', error);
    res.status(isMongoSelected() ? 503 : 500).json({ ok: false, error: error.message || 'Could not create account' });
  }
});

// ── POST /login ───────────────────────────────────────────────────────────────
app.post('/login', async (req, res) => {
  const { email, password } = req.body || {};
  if (!email || !password) return res.json({ ok: false, error: 'Email and password required' });
  try {
    let authenticated = false;
    const databaseAccount = await getDatabaseAccount();
    const localAccount = databaseAccount || isMongoSelected() ? null : await getLocalAccount();
    const account = databaseAccount || localAccount;
    if (account) {
      authenticated = account.email === email.toLowerCase().trim() &&
        await bcrypt.compare(password, account.passwordHash);
    }
    if (!authenticated && !account) {
      const cfg = getEnvironmentCredentials();
      authenticated = Boolean(
        cfg.email
        && cfg.password
        && email.toLowerCase().trim() === cfg.email.toLowerCase().trim()
        && password === cfg.password,
      );
    }
    if (authenticated) {
      if (!databaseAccount && localAccount && isConnected()) {
        try {
          await syncLocalAccountToDatabase();
        } catch (error) {
          console.error('[login] Could not sync the local account to MongoDB:', error.message);
        }
      } else if (!databaseAccount && !localAccount) {
        const { Settings } = await import('./features/settings/Models/SettingsModel.js');
        const legacy = isConnected() ? await Settings.findOne({}).lean() : null;
        try {
          await createAccount({
            email: email.toLowerCase().trim(),
            passwordHash: await bcrypt.hash(password, 12),
            displayName: legacy?.admin?.displayName || 'Admin',
            avatarUrl: legacy?.admin?.avatarUrl || '',
          });
        } catch (error) {
          console.error('[login] Could not persist the authenticated account:', error.message);
        }
      }
      req.session.auth = true;
      req.session.save(err => {
        if (err) return res.json({ ok: false, error: 'Session error' });
        res.json({ ok: true });
      });
    } else {
      res.json({ ok: false, error: 'Invalid email or password' });
    }
  } catch (e) {
    res.status(isMongoSelected() ? 503 : 500).json({ ok: false, error: e.message });
  }
});

// ── GET /logout ───────────────────────────────────────────────────────────────
app.get('/logout', (req, res) => {
  req.session.destroy(err => {
    if (err) console.error('[logout]', err);
    res.clearCookie('connect.sid');
    res.json({ ok: true });
  });
});

// ── Global error handler ──────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  console.error('[app] Error:', err.stack || err);
  res.status(500).json({ error: err.message || 'Internal server error' });
});

// ── Catch-all: serve React SPA ────────────────────────────────────────────────
// Must be added LAST, after all other routes. Call addCatchAll() from index.js.
export function addCatchAll() {
  // Binary / API paths that should NOT fall through to React
  const binaryPaths = ['/stream/', '/download/', '/share/', '/cloud/upload', '/api/'];

  app.use((err, req, res, next) => {
    console.error('[request] Error:', err.stack || err);
    if (res.headersSent) return next(err);
    res.status(500).json({ ok: false, error: 'The request failed. Check the backend log for details.' });
  });

  app.get('*', (req, res) => {
    const isBinary = binaryPaths.some(p => req.path.startsWith(p));
    if (isBinary) return res.status(404).json({ error: 'Not found' });
    const indexPath = path.join(frontendDist, 'index.html');
    res.sendFile(indexPath, err => {
      if (err) res.status(200).send('App is loading...');
    });
  });
}

export default app;
