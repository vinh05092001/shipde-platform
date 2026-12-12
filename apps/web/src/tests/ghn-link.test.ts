import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  decodeAvailability,
  decodeChallenge,
  decodeOutcome,
  isGhnOtp,
  secondsLeft,
  validateLinkIntent,
  verifyGhnOtp,
} from '../features/carriers/accounts/ghn-link-api';

test('GHN OTP validation accepts 4–8 digits including leading zeros', () => {
  for (const value of ['0427', '00000427']) assert.equal(isGhnOtp(value), true);
  for (const value of ['042', '000000427', '04a7', ' 0427', '0427\n']) {
    assert.equal(isGhnOtp(value), false);
  }
});

test('GHN OTP availability is closed to unknown or malformed environments', () => {
  assert.deepEqual(
    decodeAvailability({ data: { environments: ['sandbox', 'sandbox', 'production'] } }),
    ['sandbox', 'production']
  );
  assert.deepEqual(decodeAvailability({ data: { environments: ['sandbox', 'other'] } }), []);
  assert.deepEqual(decodeAvailability({ data: { environments: 'production' } }), []);
});

test('only a complete and masked GHN receipt starts a window', () => {
  const end = Date.parse('2026-12-12T10:00:00Z');
  const link_id = randomBytes(24).toString('base64url');
  const receipt = {
    link_id,
    masked_phone: '•••• 0000',
    ttl: 90,
    expires_at: new Date(end).toISOString(),
    resend_at: new Date(end - 30_000).toISOString(),
  };
  assert.equal(decodeChallenge(receipt)?.expires_at, end);
  assert.equal(decodeChallenge({ ...receipt, masked_phone: '0900000000' }), null);
  assert.equal(decodeChallenge({ ...receipt, resend_at: 'invalid' }), null);
  assert.equal(decodeChallenge({ ...receipt, link_id: '' }), null);
  assert.equal(secondsLeft(end, end - 1250), 2);
  assert.equal(secondsLeft(end, end + 1000), 0);
  assert.equal(validateLinkIntent('0900000000', '9007199254740991'), null);
  assert.ok(validateLinkIntent('0900000000', '9007199254740992'));
  assert.ok(validateLinkIntent('900000000', '93'));
});

test('only canonical connected results are success and errors never echo carrier text', async () => {
  const account_id = randomUUID();
  assert.equal(decodeOutcome({ status: 'CONNECTED' }), null);
  assert.deepEqual(decodeOutcome({ status: 'CONNECTED', account_id }), {
    status: 'CONNECTED',
    account_id,
  });
  assert.deepEqual(decodeOutcome({ status: 'RECONCILE' }), { status: 'RECONCILE' });
  const leak = randomBytes(18).toString('hex');
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    Response.json({ error: { code: 'OTP_ATTEMPT_LIMIT', message: leak } }, { status: 429 });
  try {
    await assert.rejects(
      verifyGhnOtp(null, randomUUID(), String(randomBytes(2).readUInt16BE()).padStart(6, '0')),
      (error: Error) => error.message.includes('quá số lần') && !error.message.includes(leak)
    );
  } finally {
    globalThis.fetch = original;
  }
});
