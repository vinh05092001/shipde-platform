import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { MatchError } from '@/features/waybill-matching/api';
import { decodeLines, fetchMatchLines } from '@/features/waybill-matching/lines-api';

// FEAT-MAT-01 Slice C1: strict decoding of listCarrierStatementWaybillMatches (D22) and its failure
// kinds (D23). The browser journeys are in e2e/waybill-matching-lines.interactions.spec.ts.
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const SHIP = 'dddddddd-0000-4000-8000-000000000004';
const line = (row_number: number, over: Record<string, unknown> = {}) => ({
  row_number,
  waybill: `GHN${row_number}`,
  rule: 'PRIMARY_EXACT',
  status: 'MATCHED',
  reason: null,
  shipment_id: SHIP,
  shipment_in_scope: true,
  ...over,
});
const missed = (row_number: number) =>
  line(row_number, { status: 'NO_MATCH', reason: 'NO_CANDIDATE', shipment_id: null });
const data = (items: unknown[], next_cursor: string | null = null, over = {}) => ({
  import_id: IMPORT,
  carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
  items,
  next_cursor,
  ...over,
});
const body = (items: unknown[], next_cursor: string | null = null, over = {}) => ({
  data: data(items, next_cursor, over),
  meta: { correlation_id: 'corr-1' },
});

test('AC-MAT-01-16: a closed page for the sent import decodes, also an empty one', () => {
  const items = [
    line(1),
    missed(2),
    line(3, { status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES', shipment_id: null }),
    line(4, { shipment_id: null, shipment_in_scope: false }),
    line(5, {
      rule: 'SECONDARY_EXACT',
      status: 'NO_MATCH',
      reason: 'NO_SOURCE_ORDER_ID',
      shipment_id: null,
    }),
  ];
  assert.deepEqual(decodeLines(body(items, 'abc_-1'), IMPORT, 0), data(items, 'abc_-1'));
  assert.deepEqual(decodeLines(body([missed(7)]), IMPORT.toUpperCase(), 6), data([missed(7)]));
  assert.deepEqual(decodeLines(body([]), IMPORT, 0), data([]));
});

test('AC-MAT-01-19: an off-contract page never decodes', () => {
  const broken: unknown[] = [
    null,
    { data: data([line(1)]) },
    { ...body([line(1)]), extra: 1 },
    body([line(1)], null, { import_id: 'aaaaaaaa-0000-4000-8000-000000000009' }),
    body([line(1)], null, { page: 1 }),
    body([line(2), line(1)]),
    body([line(1), line(1)]),
    body([line(1, { shipment_id: null })]),
    body([line(1, { reason: 'NO_CANDIDATE' })]),
    body([missed(1), line(2, { status: 'NO_MATCH', reason: 'NO_CANDIDATE' })]),
    body([line(1, { status: 'AMBIGUOUS', reason: 'NO_CANDIDATE', shipment_id: null })]),
    body([line(1, { shipment_in_scope: false })]),
    body([line(1, { rule: 'FUZZY' })]),
    body([line(1, { waybill: '' })]),
    body([line(1, { amount: 1 })]),
    body([line(0)]),
    body([], 'more'),
    body([line(1)], 'bad cursor'),
  ];
  for (const b of broken) assert.equal(decodeLines(b, IMPORT, 0), null, JSON.stringify(b));
  // A row at or before the last row already shown is refused (no repeat across pages).
  assert.equal(decodeLines(body([line(3)]), IMPORT, 3), null);
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
const reply = (status: number, json: unknown, headers: Record<string, string> = {}) => {
  const sent: Array<{ url: string; init: RequestInit }> = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(json), { status, headers });
  }) as typeof fetch;
  return sent;
};
const read = (page = { cursor: null as string | null, after: 0 }, seen: number[] = []) =>
  fetchMatchLines('tok', IMPORT, page, (s) => seen.push(s), new AbortController().signal);

test('AC-MAT-01-18: a body-free GET for the first page, then the cursor of the next', async () => {
  let sent = reply(200, body([line(1)], 'c1'));
  assert.equal((await read()).next_cursor, 'c1');
  assert.equal(sent[0].init.method, 'GET');
  assert.equal(sent[0].init.body, undefined);
  assert.ok(sent[0].url.endsWith(`/imports/${IMPORT}/waybill-matches`));
  sent = reply(200, body([missed(2)]));
  await read({ cursor: 'c1', after: 1 });
  assert.ok(sent[0].url.endsWith('/waybill-matches?cursor=c1'));
});

test('AC-MAT-01-19: failures map to kinds; a broken 200 is unknown; 401 is seen first', async () => {
  const err = (code: string) => ({
    error: { code, message: 'server' },
    meta: { correlation_id: 'corr-e' },
  });
  const kind = async () =>
    read().then(
      () => null,
      (e: MatchError) => [e.kind, e.correlationId]
    );
  reply(403, err('FORBIDDEN'));
  assert.deepEqual(await kind(), ['forbidden', 'corr-e']);
  reply(404, err('RESOURCE_NOT_FOUND'));
  assert.deepEqual(await kind(), ['not_found', 'corr-e']);
  reply(409, err('IMPORT_NOT_STAGED'));
  assert.deepEqual(await kind(), ['not_staged', 'corr-e']);
  reply(503, err('SERVICE_UNAVAILABLE'));
  assert.deepEqual(await kind(), ['unknown', 'corr-e']);
  reply(200, body([line(1, { shipment_id: null })]), { 'x-correlation-id': 'corr-h' });
  assert.deepEqual(await kind(), ['unknown', 'corr-1']);
  reply(401, err('SESSION_INVALID'));
  const seen: number[] = [];
  await assert.rejects(
    read(undefined, seen),
    (e) => e instanceof MatchError && e.kind === 'expired'
  );
  assert.deepEqual(seen, [401]);
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  await assert.rejects(read(), (e) => e instanceof MatchError && e.kind === 'unknown');
});
