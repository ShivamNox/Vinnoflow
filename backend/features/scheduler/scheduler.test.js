import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getWaveDuration,
  formatEventAlertMessage,
  getAlertDeliveryStatus,
  isConfiguredRecipient,
  parseEventInput,
  resolveRecipientAccessHash,
  resolveRecipientId,
  recoverInterruptedAlerts,
  sendAlertText,
  withTimeout,
} from './scheduler.js';

test('event input accepts a future event and trims its name', () => {
  const now = Date.now();
  const event = parseEventInput({
    title: '  Team sync  ',
    startsAt: new Date(now + 60_000).toISOString(),
    alertEnabled: true,
  }, null, now);

  assert.equal(event.title, 'Team sync');
  assert.equal(event.alertEnabled, true);
  assert.equal(event.startsAt.getTime(), now + 60_000);
});

test('event input rejects past, near, and invalid times', () => {
  const now = Date.now();
  assert.throws(() => parseEventInput({
    title: 'Past event',
    startsAt: new Date(now - 1).toISOString(),
  }, null, now), /at least 10 seconds/);
  assert.throws(() => parseEventInput({
    title: 'Invalid date',
    startsAt: 'not-a-date',
  }, null, now), /valid event date/);
});

test('past events can be edited without activating a new voice alert', () => {
  const now = Date.now();
  const pastDate = new Date(now - 60_000);
  const existing = {
    title: 'Old meeting',
    startsAt: pastDate,
    alertEnabled: false,
    status: 'completed',
  };
  const updated = parseEventInput({
    title: 'Renamed old meeting',
    startsAt: pastDate.toISOString(),
    alertEnabled: false,
  }, existing, now);

  assert.equal(updated.title, 'Renamed old meeting');
  assert.equal(updated.startsAt.getTime(), pastDate.getTime());
  const pastEnabledEvent = parseEventInput({
    title: 'Old meeting',
    startsAt: pastDate.toISOString(),
    alertEnabled: true,
  }, { ...existing, alertEnabled: true }, now);
  assert.equal(pastEnabledEvent.alertEnabled, true);
});

test('WAV duration reads the sample byte rate and data chunk', () => {
  const dataSize = 16_000;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write('WAVE', 8);
  wav.write('fmt ', 12);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(dataSize, 40);

  assert.equal(getWaveDuration(wav), 1000);
  assert.equal(getWaveDuration(Buffer.from('not a wave')), 0);
});

test('scheduled and test alerts use the same event message format', () => {
  assert.equal(formatEventAlertMessage('Team sync'), 'It is time for Team sync.');
});

test('Telegram text alert resolves the target before sending the same message', async () => {
  const operations = [];
  const client = {
    async getInputEntity(target) {
      operations.push(['resolve', target]);
      return { userId: target };
    },
    async sendMessage(entity, options) {
      operations.push(['send', entity, options]);
    },
  };
  await sendAlertText(client, 42n, 'It is time for Team sync.');
  assert.deepEqual(operations, [
    ['resolve', 42n],
    ['send', { userId: 42n }, { message: 'It is time for Team sync.' }],
  ]);
});

test('voice failures retain text delivery status', () => {
  assert.equal(getAlertDeliveryStatus(true, false), 'text_only');
  assert.equal(getAlertDeliveryStatus(true, true), 'delivered');
  assert.equal(getAlertDeliveryStatus(false, false), 'failed');
});

test('voice recipient accepts a Telegram ID or resolves a saved phone contact', async () => {
  assert.equal(isConfiguredRecipient('123456789'), true);
  assert.equal(isConfiguredRecipient('+1 (555) 123-4567'), true);
  assert.equal(isConfiguredRecipient('not-a-recipient'), false);
  assert.equal(await resolveRecipientId(null, '123456789'), 123456789n);
  assert.equal(
    await resolveRecipientId({ getEntity: async phone => ({ id: phone === '+15551234567' ? 42n : 0n }) }, '+15551234567'),
    42n,
  );
  await assert.rejects(
    resolveRecipientId({ getEntity: async () => { throw new Error('not a Telegram contact'); } }, '+15551234567'),
    /Save it as a contact/,
  );
});

test('voice call reuses the access hash from the connected Telegram session', async () => {
  assert.equal(
    await resolveRecipientAccessHash({
      getInputEntity: async target => ({ userId: target, accessHash: 987654321n }),
    }, 42n),
    '987654321',
  );
  await assert.rejects(
    resolveRecipientAccessHash({ getInputEntity: async () => ({ userId: 42n }) }, 42n),
    /Could not resolve the Telegram recipient access hash/,
  );
});

test('voice-call setup operations time out explicitly and respond to cancellation', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 10, 'Setup timed out.'), error => (
    error.code === 'VOICE_ALERT_TIMEOUT' && /Setup timed out/.test(error.message)
  ));

  let cancel;
  const cancelled = new Promise(resolve => { cancel = resolve; });
  const pending = withTimeout(new Promise(() => {}), 1000, 'Setup timed out.', cancelled);
  cancel();
  await assert.rejects(pending, error => error.code === 'CALL_CANCELLED');
});

test('startup recovery uses updateOne for both local-store and Mongo-backed model adapters', async () => {
  const updates = [];
  const model = {
    find(query) {
      assert.deepEqual(query, { status: 'calling' });
      return {
        lean: async () => [
          { eventId: 'text-alert', alertStatus: 'text_sent' },
          { eventId: 'voice-alert', alertStatus: 'calling' },
        ],
      };
    },
    async updateOne(query, update) {
      updates.push({ query, update });
    },
  };

  await recoverInterruptedAlerts(model);

  assert.deepEqual(updates, [
    {
      query: { eventId: 'text-alert', status: 'calling', alertStatus: 'text_sent' },
      update: {
        status: 'completed',
        alertStatus: 'text_only',
        alertError: 'The server restarted after sending the text alert but before completing the voice call.',
      },
    },
    {
      query: { eventId: 'voice-alert', status: 'calling', alertStatus: { $ne: 'text_sent' } },
      update: {
        status: 'failed',
        alertStatus: 'failed',
        alertError: 'The server restarted while this alert was in progress.',
      },
    },
  ]);
});
