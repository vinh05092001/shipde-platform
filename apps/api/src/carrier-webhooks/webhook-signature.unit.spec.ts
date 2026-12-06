import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import {
  EVENT_ID_HEADER,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  sign,
  verifyDelivery,
} from './webhook-signature';

const vault = new CarrierVault(randomBytes(32));
const secretFor = (id: string, version = 1) => vault.webhookSecret(id, version);
const account = randomUUID();
const body = Buffer.from('{"order_code":"GHN1","status":"delivered"}');
const now = 1_790_000_000_000;
const ts = String(now / 1000);

function headers(overrides: Record<string, string | undefined> = {}, raw = body, id = account) {
  const eventId = overrides[EVENT_ID_HEADER] ?? null;
  const timestamp = overrides[TIMESTAMP_HEADER] ?? ts;
  return {
    [TIMESTAMP_HEADER]: timestamp,
    [SIGNATURE_HEADER]: `v1=${sign(secretFor(id), timestamp, eventId, raw)}`,
    ...(eventId === null ? {} : { [EVENT_ID_HEADER]: eventId }),
    ...overrides,
  };
}

function rejected(fn: () => unknown, code = 'WEBHOOK_SIGNATURE_INVALID') {
  assert.throws(fn, (err: { code?: string }) => err.code === code);
}

test('AC-TRK-01-01 a delivery signed with the account secret verifies and binds its event id', () => {
  const paddedTimestamp = ts.padStart(12, '0');
  const sent = headers({ [TIMESTAMP_HEADER]: paddedTimestamp });
  const plain = verifyDelivery(secretFor, account, sent, body, now);
  assert.equal(plain.timestampText, paddedTimestamp);
  assert.ok(plain.senderSignature === sent[SIGNATURE_HEADER]);
  assert.equal(plain.accountId, account);
  assert.deepEqual(plain.signedAt, new Date(now));
  assert.equal(plain.eventId, null);
  const withId = headers({ [EVENT_ID_HEADER]: 'evt_1.a-b' });
  assert.equal(verifyDelivery(secretFor, account, withId, body, now).eventId, 'evt_1.a-b');
  // The event id is signed: changing or dropping it breaks the signature.
  rejected(() =>
    verifyDelivery(secretFor, account, { ...withId, [EVENT_ID_HEADER]: 'evt_2' }, body, now)
  );
  const { [EVENT_ID_HEADER]: _dropped, ...withoutId } = withId;
  rejected(() => verifyDelivery(secretFor, account, withoutId, body, now));
});

test('AC-TRK-01-03 forged, tampered, cross-account and malformed deliveries are 401', () => {
  rejected(() => verifyDelivery(secretFor, account, headers(), Buffer.from('{}'), now));
  // Another account's secret, or this signature replayed on another account's URL.
  rejected(() => verifyDelivery(secretFor, account, headers({}, body, randomUUID()), body, now));
  rejected(() => verifyDelivery(secretFor, randomUUID(), headers(), body, now));
  rejected(() => verifyDelivery(secretFor, 'not-a-uuid', headers(), body, now));
  const valid = headers();
  for (const bad of ['', 'v1=', 'v0=' + 'a'.repeat(64), 'v1=' + 'A'.repeat(64), 'v1=abc']) {
    rejected(() =>
      verifyDelivery(secretFor, account, { ...valid, [SIGNATURE_HEADER]: bad }, body, now)
    );
  }
  rejected(() =>
    verifyDelivery(
      secretFor,
      account,
      { ...valid, [SIGNATURE_HEADER]: [valid[SIGNATURE_HEADER]] },
      body,
      now
    )
  );
  for (const bad of ['', '-1', '1.5', '1e9', '1234567890123']) {
    rejected(() =>
      verifyDelivery(secretFor, account, headers({ [TIMESTAMP_HEADER]: bad }), body, now)
    );
  }
});

test('AC-TRK-01-04 a delivery signed outside the five-minute window is a replay', () => {
  const at = (offset: number) => headers({ [TIMESTAMP_HEADER]: String(now / 1000 + offset) });
  assert.ok(verifyDelivery(secretFor, account, at(-300), body, now));
  assert.ok(verifyDelivery(secretFor, account, at(300), body, now));
  rejected(() => verifyDelivery(secretFor, account, at(-301), body, now));
  rejected(() => verifyDelivery(secretFor, account, at(301), body, now));
});

test('AC-TRK-01-05 a malformed event id is a 400 field error, checked before the signature', () => {
  for (const bad of ['', 'a:b', 'a b', 'x'.repeat(129), 'évt']) {
    rejected(
      () => verifyDelivery(secretFor, account, headers({ [EVENT_ID_HEADER]: bad }), body, now),
      'VALIDATION_ERROR'
    );
  }
});

test('AC-TRK-01-07 versioned signatures (v1, v2, v10) bind keyVersion and reject version mismatches or malformed prefixes', () => {
  const v2Sig = `v2=${sign(secretFor(account, 2), ts, 'evt-v2', body, 2)}`;
  const verifiedV2 = verifyDelivery(
    secretFor,
    account,
    {
      [TIMESTAMP_HEADER]: ts,
      [EVENT_ID_HEADER]: 'evt-v2',
      [SIGNATURE_HEADER]: v2Sig,
    },
    body,
    now
  );
  assert.equal(verifiedV2.keyVersion, 2);
  assert.equal(verifiedV2.eventId, 'evt-v2');

  const v10Sig = `v10=${sign(secretFor(account, 10), ts, null, body, 10)}`;
  const verifiedV10 = verifyDelivery(
    secretFor,
    account,
    {
      [TIMESTAMP_HEADER]: ts,
      [SIGNATURE_HEADER]: v10Sig,
    },
    body,
    now
  );
  assert.equal(verifiedV10.keyVersion, 10);

  // Version mismatch: v2 key used with v1 signed prefix or v1 header prefix must fail.
  const wrongPrefix = `v2=${sign(secretFor(account, 2), ts, null, body, 1)}`;
  rejected(() =>
    verifyDelivery(
      secretFor,
      account,
      { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: wrongPrefix },
      body,
      now
    )
  );
  const wrongVersionLabel = `v1=${sign(secretFor(account, 2), ts, null, body, 2)}`;
  rejected(() =>
    verifyDelivery(
      secretFor,
      account,
      { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: wrongVersionLabel },
      body,
      now
    )
  );
  for (const bad of [
    `v01=${'a'.repeat(64)}`,
    `v0=${'a'.repeat(64)}`,
    `v1000000=${'a'.repeat(64)}`,
  ]) {
    rejected(() =>
      verifyDelivery(
        secretFor,
        account,
        { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: bad },
        body,
        now
      )
    );
  }
});
