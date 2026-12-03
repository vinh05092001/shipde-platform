import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import {
  buildQuoteSnapshot,
  type QuoteSnapshotDraft,
  type QuoteSnapshotRow,
} from './quote-snapshot';
import {
  NOW,
  RECEIVED,
  REQUEST_BODY,
  RESPONSE_BODY,
  option,
  snapshotInput,
} from './quote-snapshot.fixtures';
import { QuoteSnapshotsService, toSnapshotView } from './quote-snapshots.service';

const ids = {
  merchant: randomUUID(),
  order: randomUUID(),
  account: randomUUID(),
  actor: randomUUID(),
};
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

function draft(overrides = {}, exchange = {}): QuoteSnapshotDraft {
  const result = buildQuoteSnapshot(snapshotInput(ids, overrides, exchange), NOW);
  assert.equal(result.ok, true, JSON.stringify(result));
  return (result as { ok: true; draft: QuoteSnapshotDraft }).draft;
}

function failure(overrides = {}, exchange = {}) {
  const result = buildQuoteSnapshot(snapshotInput(ids, overrides, exchange), NOW);
  assert.equal(result.ok, false);
  return result as { ok: false; reason_code: string; field: string };
}

test('AC-QTE-03-01 keeps the exact bodies with digests and recomputes the normalized view', () => {
  const d = draft();
  assert.equal(d.request_body, REQUEST_BODY);
  assert.equal(d.response_body, RESPONSE_BODY);
  assert.equal(d.request_sha256, sha(REQUEST_BODY));
  assert.equal(d.response_sha256, sha(RESPONSE_BODY));
  assert.deepEqual(
    d.normalized.components.map((c) => c.code),
    ['BASE_FREIGHT', 'REMOTE_AREA_SURCHARGE', 'COD_FEE', 'INSURANCE_FEE', 'VAT']
  );
  assert.equal(d.normalized.total_payable_vnd, 70400);
  assert.equal(d.normalized.received_at, new Date(RECEIVED).toISOString());
  assert.equal(d.normalized.expires_at, '2026-12-03T03:30:00.000Z');
  assert.equal(d.adapter_version, 'ghn-adapter@1.4.0');
  assert.equal(d.captured_by, ids.actor);
  assert.ok(Object.isFrozen(d) && Object.isFrozen(d.normalized.components));
  // Same chosen content in another fee order hashes the same; another body does not.
  const reordered = option();
  (reordered.fees as unknown[]).reverse();
  assert.equal(draft({ option: reordered }).content_sha256, d.content_sha256);
  assert.notEqual(draft({}, { request_body: '{"weight":1300}' }).content_sha256, d.content_sha256);
  assert.equal(draft({ correlation_id: 'call 0912345678' }).correlation_id, null);
});

test('AC-QTE-03-02 refuses evidence carrying credentials or unsafe text, naming the field only', () => {
  const deep = `${'['.repeat(100_000)}${']'.repeat(100_000)}`.slice(0, 65_536);
  const cases: Array<[string, string]> = [
    ['request_body', '{"Token":' + '"abc-0912345678"}'],
    ['request_body', '{"shop":{"api_key":"k"}}'],
    ['response_body', '[{"headers":{"x":"Bearer eyJhbGciOi"}}]'],
    ['response_body', 'not json'],
    ['response_body', '42'],
    ['response_body', `{"a":"${'x'.repeat(65_536)}"}`],
    ['request_body', '{"a":"\ud800"}'],
    ['request_body', '{"a":"\u0000"}'],
    ['request_body', `${'['.repeat(33)}${']'.repeat(33)}`],
    ['request_body', deep],
  ];
  for (const [key, body] of cases) {
    const result = failure({}, { [key]: body });
    assert.equal(result.reason_code, 'EVIDENCE_REJECTED', body.slice(0, 40));
    assert.equal(result.field, `exchange.${key}`);
    assert.doesNotMatch(JSON.stringify(result), /0912345678|eyJ|api_key/);
  }
  assert.equal(
    draft({}, { request_body: `${'['.repeat(32)}${']'.repeat(32)}` }).request_body.length,
    64
  );
});

test('AC-QTE-03-03 rejects malformed ids, keys, clocks and carrier options', () => {
  const cases: Array<[object, object, string, string]> = [
    [{ order_id: 'x' }, {}, 'INVALID_INPUT', 'order_id'],
    [{ capture_key: 'has space' }, {}, 'INVALID_INPUT', 'capture_key'],
    [{}, { received_at_ms: NOW + 1 }, 'INVALID_INPUT', 'exchange.received_at_ms'],
    [{}, { received_at_ms: 1.5 }, 'INVALID_INPUT', 'exchange.received_at_ms'],
    [{}, { extra: 1 }, 'INVALID_INPUT', 'exchange'],
    [{}, { adapter_version: '' }, 'INVALID_INPUT', 'exchange.adapter_version'],
    [{ option: option({ total_fee_vnd: 70401 }) }, {}, 'INVALID_RESPONSE', 'option.total_fee_vnd'],
  ];
  for (const [overrides, exchange, code, field] of cases) {
    assert.deepEqual({ ...failure(overrides, exchange) }, { ok: false, reason_code: code, field });
  }
});

/** In-memory stand-in for the two tables the service touches. */
function fakePrisma(accountCode: string | null) {
  const rows: Array<Record<string, unknown>> = [];
  let raceOnce: Record<string, unknown> | null = null;
  const prisma = {
    rows,
    raceWith(row: Record<string, unknown>) {
      raceOnce = row;
    },
    carrierAccount: { findFirst: async () => (accountCode ? { carrier_code: accountCode } : null) },
    quoteSnapshot: {
      findUnique: async ({
        where,
      }: {
        where: { merchant_id_capture_key: { capture_key: string } };
      }) => rows.find((r) => r.capture_key === where.merchant_id_capture_key.capture_key) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        if (raceOnce) {
          rows.push(raceOnce);
          raceOnce = null;
          throw new Prisma.PrismaClientKnownRequestError('dup', {
            code: 'P2002',
            clientVersion: 'x',
          });
        }
        if (data.order_id === ids.actor) {
          throw new Prisma.PrismaClientKnownRequestError('fk', {
            code: 'P2003',
            clientVersion: 'x',
          });
        }
        const row = { id: randomUUID(), captured_at: new Date(NOW), ...data };
        rows.push(row);
        return row;
      },
    },
  };
  return prisma;
}

const service = (prisma: ReturnType<typeof fakePrisma>) =>
  new QuoteSnapshotsService(prisma as unknown as PrismaService);

test('AC-QTE-03-04 records once per key, replays, conflicts, and refuses expired or foreign scope', async () => {
  const prisma = fakePrisma('GHN');
  const first = await service(prisma).record(snapshotInput(ids), NOW);
  assert.equal(first.ok, true);
  const snap = (first as Extract<typeof first, { ok: true }>).snapshot;
  assert.equal(snap.carrier_code, 'GHN');
  assert.equal(snap.total_payable_vnd, 70400);
  assert.equal(snap.integrity, 'VERIFIED');
  assert.equal(prisma.rows[0]?.correlation_id, '6f1c2f5e-3b7a-4c1d-9e2f-0a1b2c3d4e5f');
  const again = await service(prisma).record(snapshotInput(ids), NOW + 3_600_000);
  assert.deepEqual([again.ok, (again as { replayed?: boolean }).replayed], [true, true]);
  const other = await service(prisma).record(
    snapshotInput(ids, { option: option({ expires_at: undefined }) }),
    NOW
  );
  assert.deepEqual(
    { ...other },
    { ok: false, reason_code: 'CAPTURE_KEY_CONFLICT', field: 'capture_key' }
  );
  const expired = await service(prisma).record(
    snapshotInput(ids, { capture_key: 'k2' }),
    Date.parse('2026-12-03T03:30:00Z')
  );
  assert.equal((expired as { reason_code?: string }).reason_code, 'QUOTE_EXPIRED');
  const foreignOrder = await service(prisma).record(
    snapshotInput({ ...ids, order: ids.actor }, { capture_key: 'k3' }),
    NOW
  );
  assert.deepEqual({ ...foreignOrder }, { ok: false, reason_code: 'NOT_FOUND', field: 'order_id' });
  const noAccount = await service(fakePrisma(null)).record(snapshotInput(ids), NOW);
  assert.deepEqual(
    { ...noAccount },
    { ok: false, reason_code: 'NOT_FOUND', field: 'carrier_account_id' }
  );
  assert.equal(prisma.rows.length, 1);
});

test('AC-QTE-03-04 a concurrent capture with the same key answers from the committed row', async () => {
  const prisma = fakePrisma('GHN');
  const d = draft();
  prisma.raceWith({
    ...d,
    id: randomUUID(),
    captured_at: new Date(NOW),
    carrier_code: 'GHN',
    service_code: 'GHN_STANDARD',
    total_payable_vnd: 70400n,
    fee_catalog_revision: 'r',
    received_at: new Date(RECEIVED),
    expires_at: new Date(NOW + 60_000),
    expiry_source: 'PROVIDER',
  });
  const result = await service(prisma).record(snapshotInput(ids), NOW);
  assert.deepEqual([result.ok, (result as { replayed?: boolean }).replayed], [true, true]);
});

test('AC-QTE-03-05 a read re-hashes the stored bodies and fails closed on an unsafe total', () => {
  const row: QuoteSnapshotRow = {
    id: randomUUID(),
    order_id: ids.order,
    carrier_account_id: ids.account,
    carrier_code: 'GHN',
    service_code: 'GHN_STANDARD',
    request_body: REQUEST_BODY,
    request_sha256: sha(REQUEST_BODY),
    response_body: RESPONSE_BODY,
    response_sha256: sha(RESPONSE_BODY),
    normalized: {},
    total_payable_vnd: 70400n,
    fee_catalog_revision: 'r',
    adapter_version: 'v1',
    received_at: new Date(RECEIVED),
    expires_at: new Date(NOW),
    expiry_source: 'PROVIDER',
    captured_by: ids.actor,
    captured_at: new Date(NOW),
  };
  assert.equal(toSnapshotView(row).integrity, 'VERIFIED');
  assert.equal(
    toSnapshotView({ ...row, response_body: RESPONSE_BODY.replace('70400', '60400') }).integrity,
    'MISMATCH'
  );
  assert.throws(() => toSnapshotView({ ...row, total_payable_vnd: 2n ** 53n }), /OUT_OF_RANGE/);
});
