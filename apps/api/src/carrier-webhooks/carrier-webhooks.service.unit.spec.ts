import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import type { PrismaService } from '../prisma/prisma.service';
import { CarrierWebhooksService } from './carrier-webhooks.service';
import { EVENT_ID_HEADER, SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from './webhook-signature';

const vault = new CarrierVault(randomBytes(32));
const account = randomUUID();
const now = 1_790_000_000_000;
type Row = { id: string; body_sha256: string; received_at: Date; dedupe_key: string };

interface AccountMeta {
  webhook_secret_version?: number;
  webhook_secret_previous_version?: number | null;
  webhook_secret_previous_expires_at?: Date | null;
}

/** In-memory ledger with the unique key; `raceOnce` stores a winner just before the next create. */
function fakeDb(status = 'ACTIVE', raceOnce?: Buffer, secretMeta: AccountMeta = {}) {
  const rows: Row[] = [];
  const reads: string[] = [];
  const db = {
    carrierAccount: {
      findUnique: async () => {
        reads.push('account');
        return status === 'MISSING'
          ? null
          : {
              id: account,
              merchant_id: randomUUID(),
              status,
              ...secretMeta,
            };
      },
    },
    carrierWebhookEvent: {
      findUnique: async ({ where }: { where: { carrier_account_id_dedupe_key: Row } }) =>
        rows.find((r) => r.dedupe_key === where.carrier_account_id_dedupe_key.dedupe_key) ?? null,
      create: async ({ data }: { data: Row }) => {
        if (raceOnce) {
          const body_sha256 = createHash('sha256').update(raceOnce).digest('hex');
          rows.push({ ...data, id: randomUUID(), body_sha256, received_at: new Date() });
          raceOnce = undefined;
        }
        if (rows.some((r) => r.dedupe_key === data.dedupe_key)) throw { code: 'P2002' };
        const row = { ...data, id: randomUUID(), received_at: new Date() };
        rows.push(row);
        return row;
      },
    },
  };
  const service = new CarrierWebhooksService(db as unknown as PrismaService, vault);
  return { service, rows, reads };
}

function deliver(raw: Buffer, eventId: string | null = null, version = 1, atMs = now) {
  const ts = String(Math.floor(atMs / 1000));
  return {
    [TIMESTAMP_HEADER]: ts,
    [SIGNATURE_HEADER]: `v${version}=${sign(vault.webhookSecret(account, version), ts, eventId, raw, version)}`,
    ...(eventId ? { [EVENT_ID_HEADER]: eventId } : {}),
  };
}

const code = (expected: string) => (err: { code?: string }) => err.code === expected;
const body = Buffer.from('{"status":"delivered"}');

test('AC-TRK-01-02 a redelivery returns the stored event; the same id with other bytes conflicts', async () => {
  const { service, rows } = fakeDb();
  const first = await service.ingest(account, deliver(body, 'evt-1'), body, now);
  assert.equal(first.status, 'ACCEPTED');
  const again = await service.ingest(account, deliver(body, 'evt-1'), body, now);
  assert.deepEqual(again, { ...first, status: 'DUPLICATE' });
  const other = Buffer.from('{"status":"returned"}');
  await assert.rejects(
    service.ingest(account, deliver(other, 'evt-1'), other, now),
    code('IDEMPOTENCY_CONFLICT')
  );
  // Without an event id the body hash is the key.
  assert.equal((await service.ingest(account, deliver(body), body, now)).status, 'ACCEPTED');
  assert.equal((await service.ingest(account, deliver(body), body, now)).status, 'DUPLICATE');
  assert.deepEqual(
    rows.map((r) => r.dedupe_key),
    ['event:evt-1', `sha256:${createHash('sha256').update(body).digest('hex')}`]
  );
});

test('AC-TRK-01-02 a concurrent insert of the same delivery answers DUPLICATE, not an error', async () => {
  const { service, rows } = fakeDb('ACTIVE', body);
  const result = await service.ingest(account, deliver(body, 'evt-race'), body, now);
  assert.equal(result.status, 'DUPLICATE');
  assert.equal(rows.length, 1);
  const lost = fakeDb('ACTIVE', Buffer.from('{"status":"other"}'));
  await assert.rejects(
    lost.service.ingest(account, deliver(body, 'evt-race'), body, now),
    code('IDEMPOTENCY_CONFLICT')
  );
});

test('AC-TRK-01-03 nothing is read before the signature verifies; unknown or revoked accounts are 401', async () => {
  const forged = fakeDb();
  await assert.rejects(
    forged.service.ingest(
      account,
      { ...deliver(body), [SIGNATURE_HEADER]: `v1=${'0'.repeat(64)}` },
      body,
      now
    ),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  assert.deepEqual(forged.reads, []);
  for (const status of ['MISSING', 'REVOKED']) {
    const { service, rows } = fakeDb(status);
    await assert.rejects(
      service.ingest(account, deliver(body), body, now),
      code('WEBHOOK_SIGNATURE_INVALID')
    );
    assert.equal(rows.length, 0);
  }
});

test('AC-TRK-01-05 a signed body that is not a UTF-8 JSON object is a 400 and is not stored', async () => {
  for (const raw of ['[1]', 'null', '{"a":', '"x"']
    .map((s) => Buffer.from(s))
    .concat(Buffer.from([0x7b, 0xff, 0x7d]))) {
    const { service, rows, reads } = fakeDb();
    await assert.rejects(service.ingest(account, deliver(raw), raw, now), code('VALIDATION_ERROR'));
    assert.equal(rows.length + reads.length, 0);
  }
});

test('AC-TRK-01-07 current v2 and previous v1 verify during overlap, expired v1 is denied, and forged v2 makes zero DB reads', async () => {
  const overlapEndMs = now + 600_000;
  const { service, rows } = fakeDb('ACTIVE', undefined, {
    webhook_secret_version: 2,
    webhook_secret_previous_version: 1,
    webhook_secret_previous_expires_at: new Date(overlapEndMs),
  });

  // Both v2 (current) and v1 (previous) verify during overlap.
  const v2Accepted = await service.ingest(account, deliver(body, 'evt-v2', 2, now), body, now);
  assert.equal(v2Accepted.status, 'ACCEPTED');

  const v1DuringOverlap = await service.ingest(
    account,
    deliver(body, 'evt-v1-overlap', 1, now + 300_000),
    body,
    now + 300_000
  );
  assert.equal(v1DuringOverlap.status, 'ACCEPTED');

  // Redelivery of an event originally sent with v1 using v2 deduplicates cleanly.
  const v2Redelivery = await service.ingest(
    account,
    deliver(body, 'evt-v1-overlap', 2, now + 310_000),
    body,
    now + 310_000
  );
  assert.equal(v2Redelivery.status, 'DUPLICATE');
  assert.equal(v2Redelivery.event_id, v1DuringOverlap.event_id);

  // At and after overlap expiry, previous v1 is denied while current v2 continues to verify.
  await assert.rejects(
    service.ingest(account, deliver(body, 'evt-v1-at-exp', 1, overlapEndMs), body, overlapEndMs),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  // Even with a backdated timestamp still within the 300s replay window, server clock rejects expired v1.
  await assert.rejects(
    service.ingest(
      account,
      deliver(body, 'evt-v1-backdated', 1, overlapEndMs - 10_000),
      body,
      overlapEndMs + 10_000
    ),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  const v2AfterExpiry = await service.ingest(
    account,
    deliver(body, 'evt-v2-after', 2, overlapEndMs + 10_000),
    body,
    overlapEndMs + 10_000
  );
  assert.equal(v2AfterExpiry.status, 'ACCEPTED');
  assert.equal(rows.length, 3);

  // Unissued future version v3 is rejected.
  await assert.rejects(
    service.ingest(account, deliver(body, 'evt-v3', 3, now), body, now),
    code('WEBHOOK_SIGNATURE_INVALID')
  );

  // Zero-overlap rotation immediately rejects v1.
  const noOverlap = fakeDb('ACTIVE', undefined, {
    webhook_secret_version: 2,
    webhook_secret_previous_version: null,
    webhook_secret_previous_expires_at: null,
  });
  await assert.rejects(
    noOverlap.service.ingest(account, deliver(body, 'evt-v1-cutoff', 1, now), body, now),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  assert.equal(
    (await noOverlap.service.ingest(account, deliver(body, 'evt-v2-cutoff', 2, now), body, now))
      .status,
    'ACCEPTED'
  );

  // Subsequent rotation (v3, previous=2) immediately invalidates v1.
  const rotatedTwice = fakeDb('ACTIVE', undefined, {
    webhook_secret_version: 3,
    webhook_secret_previous_version: 2,
    webhook_secret_previous_expires_at: new Date(overlapEndMs),
  });
  await assert.rejects(
    rotatedTwice.service.ingest(account, deliver(body, 'evt-v1-old', 1, now), body, now),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  assert.equal(
    (await rotatedTwice.service.ingest(account, deliver(body, 'evt-v2-prev', 2, now), body, now))
      .status,
    'ACCEPTED'
  );

  // Forged v2 signature fails before any database read.
  const forged = fakeDb('ACTIVE', undefined, { webhook_secret_version: 2 });
  await assert.rejects(
    forged.service.ingest(
      account,
      { ...deliver(body, null, 2, now), [SIGNATURE_HEADER]: `v2=${'0'.repeat(64)}` },
      body,
      now
    ),
    code('WEBHOOK_SIGNATURE_INVALID')
  );
  assert.deepEqual(forged.reads, []);
});
