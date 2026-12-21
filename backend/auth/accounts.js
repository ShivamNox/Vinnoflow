import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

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

export async function getAccount() {
  const accounts = await readAccounts();
  return accounts[0] || null;
}

export async function createAccount(account) {
  let created;
  const operation = writeQueue.then(async () => {
    const accounts = await readAccounts();
    if (accounts.length) return false;
    created = {
      email: account.email.toLowerCase().trim(),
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

export async function updateAccount(updates) {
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
