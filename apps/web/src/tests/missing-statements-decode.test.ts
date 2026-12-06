import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import type { MissingStatementItem } from '@shipde/contracts';
import {
  decodeList,
  failureOf,
  fetchMissingStatements,
  ListError,
  PAGE_SIZE,
} from '@/features/missing-statements/api';
import { mergeRows, summarize } from '@/features/missing-statements/counts';
import { FAILURE_TEXT } from '@/features/missing-statements/labels';

// FEAT-MIS-01 Slice B: strict decoding of listMissingStatements (D16), the six counts over loaded
// rows (D15) and the failure kinds (D17). Browser journeys: e2e/missing-statements.interactions.
const VERSION = 'cccccccc-0000-4000-8000-000000000003';
const MILESTONES = {
  a: '2026-11-03T03:00:00.000Z',
  b: '2026-11-06T10:00:00.000Z',
  c: '2026-11-11T17:00:00.000Z',
};
const item = (n: number, over: Record<string, unknown> = {}) => ({
  shipment_id: `aaaaaaaa-0000-4000-8000-${String(n).padStart(12, '0')}`,
  tracking_code: `GHN${n}`,
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  delivered_at: '2026-11-01T03:00:00.000Z',
  state: 'OVERDUE_MISSING_COD_SUSPECTED',
  reason_code: null,
  policy_version_id: VERSION,
  milestones: MILESTONES,
  ...over,
});
const incomplete = (n: number, over: Record<string, unknown> = {}) =>
  item(n, {
    state: 'DATA_INCOMPLETE',
    reason_code: 'NO_SETTLEMENT_POLICY',
    policy_version_id: null,
    milestones: null,
    ...over,
  });
const body = (data: unknown[], meta: Record<string, unknown> = {}) => ({
  data,
  meta: { correlation_id: 'corr-1', page: 1, page_size: PAGE_SIZE, has_more: false, ...meta },
});

test('AC-MIS-01-09: a closed answer for the page asked decodes', () => {
  const rows = [
    item(1),
    item(2, { state: 'NOT_ELIGIBLE' }),
    incomplete(3, { delivered_at: null, reason_code: 'NO_DELIVERY_TIME' }),
    incomplete(4, { reason_code: 'INVALID_SETTLEMENT_POLICY', policy_version_id: VERSION }),
    incomplete(5, { reason_code: 'NO_LOCKED_REMITTANCE', policy_version_id: VERSION }),
  ];
  const page = decodeList(body(rows, { has_more: true }), 1);
  assert.deepEqual(page, { items: rows, page: 1, hasMore: true, correlationId: 'corr-1' });
  assert.deepEqual(decodeList(body([], { page: 2 }), 2)?.items, []);
});

test('AC-MIS-01-09: an off-contract answer never decodes', () => {
  const broken: unknown[] = [
    null,
    { data: [] },
    { ...body([]), extra: 1 },
    body([], { page: 2 }),
    body([], { page_size: 0 }),
    body([], { page_size: 201 }),
    body([], { has_more: 'no' }),
    body([item(1), item(2)], { page_size: 1 }),
    body([item(1, { amount: 1 })]),
    body([item(1, { shipment_id: 'x' })]),
    body([item(1, { tracking_code: ' ' })]),
    body([item(1, { state: 'MISSING' })]),
    body([item(1, { reason_code: 'NO_DELIVERY_TIME' })]),
    body([item(1, { policy_version_id: null })]),
    body([item(1, { delivered_at: null })]),
    body([item(1, { milestones: null })]),
    body([item(1, { milestones: { ...MILESTONES, b: MILESTONES.c, c: MILESTONES.b } })]),
    body([item(1, { milestones: { ...MILESTONES, a: '2026-02-30T00:00:00Z' } })]),
    body([item(1, { milestones: { ...MILESTONES, d: MILESTONES.c } })]),
    body([incomplete(1, { reason_code: null })]),
    body([incomplete(1, { reason_code: 'AMBIGUOUS_SETTLEMENT_POLICY' })]),
    body([incomplete(1, { milestones: MILESTONES })]),
  ];
  for (const b of broken) assert.equal(decodeList(b, 1), null, JSON.stringify(b));
});

test('AC-MIS-01-10: six counts over loaded rows, each waybill once, partial while more exist', () => {
  const rowsOf = (list: unknown[]) => list as MissingStatementItem[];
  const first = rowsOf([item(1), item(2), incomplete(3)]);
  const second = rowsOf([item(2, { state: 'NOT_ELIGIBLE' }), item(4, { state: 'NOT_ELIGIBLE' })]);
  const rows = mergeRows(first, second);
  assert.deepEqual(
    rows.map((r) => r.tracking_code),
    ['GHN1', 'GHN2', 'GHN3', 'GHN4']
  );
  const partial = summarize(rows, true);
  assert.deepEqual(partial, {
    counts: {
      OVERDUE_MISSING_COD_SUSPECTED: 2,
      BATCH_CLOSED_WAITING_TRANSFER: 0,
      ELIGIBLE_WAITING_BATCH: 0,
      NOT_ELIGIBLE: 1,
      VALID_EXCLUSION: 0,
      DATA_INCOMPLETE: 1,
    },
    loaded: 4,
    partial: true,
  });
  assert.equal(summarize([], false).partial, false);
  assert.equal(Object.values(summarize([], false).counts).length, 6);
});

test('AC-MIS-01-11: each failure status maps to its own kind', () => {
  const kind = (status: number) => failureOf(status, 'c').kind;
  assert.equal(kind(401), 'expired');
  assert.equal(kind(403), 'forbidden');
  assert.equal(kind(503), 'busy');
  assert.equal(kind(400), 'unknown');
  assert.equal(kind(500), 'unknown');
  assert.equal(failureOf(403, 'corr-9').correlationId, 'corr-9');
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, json: unknown) => {
  const sent: string[] = [];
  globalThis.fetch = (async (url: string) => {
    sent.push(url);
    return new Response(JSON.stringify(json), { status });
  }) as typeof fetch;
  return sent;
};
const fail = async (seen: number[] = []) => {
  try {
    await fetchMissingStatements('tok', 1, (s) => seen.push(s), new AbortController().signal);
  } catch (error) {
    assert.ok(error instanceof ListError);
    return error;
  }
  assert.fail('expected a ListError');
};

test('AC-MIS-01-11: the read asks one page of 200 and never shows server text', async () => {
  const sent = reply(200, body([item(1)]));
  const page = await fetchMissingStatements('tok', 1, () => {}, new AbortController().signal);
  assert.equal(page.items.length, 1);
  assert.match(sent[0], /\/api\/v1\/missing-statements\?page=1&page_size=200$/);

  const serverText = {
    error: { code: 'X', message: 'SERVER-ONLY' },
    meta: { correlation_id: 'c-4' },
  };
  const seen: number[] = [];
  reply(401, serverText);
  const expired = await fail(seen);
  assert.deepEqual([expired.kind, expired.correlationId, seen], ['expired', 'c-4', [401]]);
  reply(503, serverText);
  assert.equal((await fail()).kind, 'busy');
  reply(200, body([item(1, { state: 'MISSING' })]));
  assert.equal((await fail()).kind, 'unknown');
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  assert.deepEqual([(await fail()).kind, (await fail()).correlationId], ['unknown', null]);
  for (const text of Object.values(FAILURE_TEXT)) assert.ok(!text.includes('SERVER-ONLY'));
});
