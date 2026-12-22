import assert from 'node:assert/strict';
import test from 'node:test';
import { selectAccountSource } from './accounts.js';

test('shared MongoDB credentials take precedence over a stale clone-local account', () => {
  const databaseAccount = { email: 'owner@example.com', passwordHash: 'mongo-hash' };
  const localAccount = { email: 'old@example.com', passwordHash: 'local-hash' };

  assert.equal(selectAccountSource(databaseAccount, localAccount), databaseAccount);
});

test('local account remains available when MongoDB has no complete credentials', () => {
  const localAccount = { email: 'owner@example.com', passwordHash: 'local-hash' };

  assert.equal(selectAccountSource(null, localAccount), localAccount);
  assert.equal(selectAccountSource({ email: 'owner@example.com', passwordHash: '' }, localAccount), localAccount);
});

test('configured MongoDB never falls back to a clone-local account', () => {
  const localAccount = { email: 'owner@example.com', passwordHash: 'local-hash' };

  assert.equal(selectAccountSource(null, localAccount, true), null);
  assert.equal(
    selectAccountSource(
      { email: 'owner@example.com', passwordHash: 'mongo-hash' },
      localAccount,
      true,
    ).passwordHash,
    'mongo-hash',
  );
});
