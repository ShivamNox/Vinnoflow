import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { isConnected, isMongoSelected } from '../config/db.js';

const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../data');
const ACCOUNTS_FILE = path.join(DATA_DIR, 'accounts.json');

async function readAccounts() {
  try {
    return JSON.parse(await fs.readFile(ACCOUNTS_FILE, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

async function writeAccounts(accounts) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const temporaryFile = `${ACCOUNTS_FILE}.tmp`;
  await fs.writeFile(temporaryFile, JSON.stringify(accounts, null, 2), { mode: 0o600 });
  await fs.rename(temporaryFile, ACCOUNTS_FILE);
}

let writeQueue = Promise.resolve();

export function selectAccountSource(databaseAccount, localAccount, mongoSelected = false) {
  if (databaseAccount?.email && databaseAccount?.passwordHash) return databaseAccount;
  return mongoSelected ? null : localAccount;
}

export async function getLocalAccount() {
  const accounts = await readAccounts();
  return accounts[0] || null;
}

export async function getDatabaseAccount() {
  if (!isMongoSelected()) return null;
  if (!isConnected()) throw new Error('MongoDB is configured but not connected');
  const { Settings } = await import('../features/settings/Models/SettingsModel.js');
  const settings = await Settings.findOne({}).lean();
  const admin = settings?.admin;
  if (!admin?.email || !admin?.passwordHash) return null;
  return {
    email: admin.email.toLowerCase().trim(),
    passwordHash: admin.passwordHash,
    displayName: admin.displayName || '',
    avatarUrl: admin.avatarUrl || '',
  };
}

export async function getAccount() {
  const mongoSelected = isMongoSelected();
  const databaseAccount = mongoSelected ? await getDatabaseAccount() : null;
  const localAccount = mongoSelected ? null : await getLocalAccount();
  return selectAccountSource(databaseAccount, localAccount, mongoSelected);
}

export async function createAccount(account) {
  const normalizedEmail = account.email.toLowerCase().trim();
  if (isMongoSelected()) {
    if (!isConnected()) throw new Error('MongoDB is configured but not connected');
    const { Settings } = await import('../features/settings/Models/SettingsModel.js');
    let settings = await Settings.findOne({});
    if (!settings) settings = await Settings.create({});

    const storedEmail = settings.admin?.email?.toLowerCase().trim() || '';
    if (settings.admin?.passwordHash || (storedEmail && storedEmail !== normalizedEmail)) return null;

    settings.admin.email = normalizedEmail;
    settings.admin.passwordHash = account.passwordHash;
    settings.admin.displayName = account.displayName || settings.admin.displayName || '';
    settings.admin.avatarUrl = account.avatarUrl || settings.admin.avatarUrl || '';
    settings.setupComplete = true;
    await settings.save();
    return {
      email: normalizedEmail,
      passwordHash: account.passwordHash,
      displayName: settings.admin.displayName,
      avatarUrl: settings.admin.avatarUrl,
    };
  }

  let created;
  const operation = writeQueue.then(async () => {
    const accounts = await readAccounts();
    if (accounts.length) return false;
    created = {
      email: normalizedEmail,
      passwordHash: account.passwordHash,
      displayName: account.displayName || '',
      avatarUrl: account.avatarUrl || '',
    };
    await writeAccounts([created]);
    return true;
  });
  writeQueue = operation.catch(() => {});
  const ok = await operation;
  return ok ? created : null;
}

export async function syncLocalAccountToDatabase() {
  if (!isMongoSelected()) return false;
  if (!isConnected()) throw new Error('MongoDB is configured but not connected');
  const localAccount = await getLocalAccount();
  if (!localAccount) return false;

  const { Settings } = await import('../features/settings/Models/SettingsModel.js');
  let settings = await Settings.findOne({});
  if (!settings) settings = await Settings.create({});

  const storedEmail = settings.admin?.email?.toLowerCase().trim() || '';
  if (settings.admin?.passwordHash || (storedEmail && storedEmail !== localAccount.email.toLowerCase().trim())) {
    return false;
  }

  settings.admin.email = localAccount.email.toLowerCase().trim();
  settings.admin.passwordHash = localAccount.passwordHash;
  settings.admin.displayName = localAccount.displayName || settings.admin.displayName || '';
  settings.admin.avatarUrl = localAccount.avatarUrl || settings.admin.avatarUrl || '';
  settings.setupComplete = true;
  await settings.save();
  return true;
}

export async function updateAccount(updates) {
  if (isMongoSelected()) {
    if (!isConnected()) throw new Error('MongoDB is configured but not connected');
    const { Settings } = await import('../features/settings/Models/SettingsModel.js');
    const settings = await Settings.findOne({});
    if (!settings) return null;
    for (const [key, value] of Object.entries(updates)) {
      if (key in settings.admin) settings.admin[key] = value;
    }
    await settings.save();
    return {
      email: settings.admin.email,
      passwordHash: settings.admin.passwordHash,
      displayName: settings.admin.displayName,
      avatarUrl: settings.admin.avatarUrl,
    };
  }

  let updated;
  const operation = writeQueue.then(async () => {
    const accounts = await readAccounts();
    if (!accounts.length) return null;
    updated = { ...accounts[0], ...updates };
    await writeAccounts([updated]);
    return updated;
  });
  writeQueue = operation.catch(() => {});
  return operation;
}
