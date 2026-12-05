import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  type Continuation,
  decodeStatusPage,
  readStatusPage,
  StatusError,
  statusPageUrl,
} from '@/features/processing-status/api';

// FEAT-MAT-04 Slice B1: strict decode (D13), paging request (D14) and failure kinds (D15).
const IMPORT = 'aaaaaaaa-0000-4000-8000-000000000001';
const ACCOUNT = 'bbbbbbbb-0000-4000-8000-000000000002';
const SHIPMENT = 'dddddddd-0000-4000-8000-000000000004';
type Item = Record<string, unknown>;
const item = (row: number, over: Item = {}): Item => ({
  normalized_waybill: `GHN${row}`,
  status: 'CARRIER_ONLY',
  first_row_number: row,
  line_count: 1,
  matched_shipment: null,
  ...over,
});
const body = (items: Item[], over: Item = {}) => ({
  data: {
    import_id: IMPORT,
    carrier_account_id: ACCOUNT,
    import_status: 'STAGED',
    normalization_version: 1,
    items,
    next_cursor: null,
    ...over,
  },
  meta: { correlation_id: 'corr-1' },
});
const staged = [
  item(1, { status: 'MATCHED', matched_shipment: { id: SHIPMENT, in_scope: true } }),
  item(2, { status: 'MATCHED', matched_shipment: { id: null, in_scope: false } }),
  item(4, { line_count: 2 }),
  item(5, { status: 'AMBIGUOUS' }),
];

test('AC-MAT-04-10: a closed STAGED or BLOCKED page of the requested import decodes', () => {
  const page = decodeStatusPage(
    body(staged, { next_cursor: 'abc_-1' }),
    IMPORT.toUpperCase(),
    null
  );
  assert.equal(page?.correlationId, 'corr-1');
  assert.equal(page?.page.items.length, 4);
  assert.equal(page?.page.next_cursor, 'abc_-1');
  const blocked = body([item(1, { status: 'DATA_INCOMPLETE' })], { import_status: 'BLOCKED' });
  assert.equal(decodeStatusPage(blocked, IMPORT, null)?.page.import_status, 'BLOCKED');
  assert.equal(decodeStatusPage(body([]), IMPORT, null)?.page.items.length, 0);
});

test('AC-MAT-04-11: an off-contract answer is rejected whole', () => {
  const bad: [string, unknown][] = [
    ['another import', body(staged, { import_id: ACCOUNT })],
    ['DATA_INCOMPLETE on a STAGED page', body([item(1, { status: 'DATA_INCOMPLETE' })])],
    ['MATCHED on a BLOCKED page', body([staged[0]], { import_status: 'BLOCKED' })],
    ['SOURCE_ONLY', body([item(1, { status: 'SOURCE_ONLY' })])],
    [
      'shipment on CARRIER_ONLY',
      body([item(1, { matched_shipment: { id: null, in_scope: false } })]),
    ],
    ['MATCHED without shipment', body([item(1, { status: 'MATCHED' })])],
    [
      'id with in_scope false',
      body([item(1, { status: 'MATCHED', matched_shipment: { id: SHIPMENT, in_scope: false } })]),
    ],
    [
      'no id with in_scope true',
      body([item(1, { status: 'MATCHED', matched_shipment: { id: null, in_scope: true } })]),
    ],
    ['rows out of order', body([item(3), item(2)])],
    ['repeated row', body([item(2), item(2, { normalized_waybill: 'X' })])],
    ['repeated waybill', body([item(1), item(2, { normalized_waybill: 'GHN1' })])],
    ['empty waybill', body([item(1, { normalized_waybill: '' })])],
    ['zero line count', body([item(1, { line_count: 0 })])],
    ['extra item key', body([item(1, { amount: 1 })])],
    ['extra page key', body(staged, { counts: {} })],
    ['extra meta key', { ...body(staged), meta: { correlation_id: 'c', next_cursor: null } }],
    ['version 2', body(staged, { normalization_version: 2 })],
    ['bad cursor', body(staged, { next_cursor: 'a b' })],
    ['too many items', body(Array.from({ length: 51 }, (_, i) => item(i + 1)))],
    ['no envelope', staged],
  ];
  for (const [name, answer] of bad)
    assert.equal(decodeStatusPage(answer, IMPORT, null), null, name);
});

test('AC-MAT-04-12: a later page must continue the same statement after the last loaded row', () => {
  const after: Continuation = {
    importStatus: 'STAGED',
    carrierAccountId: ACCOUNT,
    afterRow: 5,
    waybills: new Set(['GHN1', 'GHN5']),
  };
  assert.ok(decodeStatusPage(body([item(6), item(9)]), IMPORT, after));
  assert.equal(decodeStatusPage(body([item(5, { normalized_waybill: 'N' })]), IMPORT, after), null);
  assert.equal(
    decodeStatusPage(body([item(7, { normalized_waybill: 'GHN1' })]), IMPORT, after),
    null
  );
  const switched = body([item(6, { status: 'DATA_INCOMPLETE' })], { import_status: 'BLOCKED' });
  assert.equal(decodeStatusPage(switched, IMPORT, after), null);
  const otherAccount = body([item(6)], { carrier_account_id: SHIPMENT });
  assert.equal(decodeStatusPage(otherAccount, IMPORT, after), null);
  const url = new URL(statusPageUrl(IMPORT, 'cur_1'));
  assert.match(
    url.pathname,
    /\/api\/v1\/carrier-statements\/imports\/[^/]+\/waybill-processing-statuses$/
  );
  assert.equal(url.search, '?limit=50&cursor=cur_1');
  assert.equal(new URL(statusPageUrl(IMPORT, null)).search, '?limit=50');
});

const answer = (status: number, json: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(json), { status, headers });

async function read(res: Response | Error) {
  const seen: { status: number[]; init?: RequestInit } = { status: [] };
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    seen.init = init;
    if (res instanceof Error) throw res;
    return res;
  }) as typeof fetch;
  try {
    const signal = new AbortController().signal;
    const onStatus = (s: number) => seen.status.push(s);
    const page = await readStatusPage('t', IMPORT, null, null, onStatus, signal).catch((e) => e);
    return { page, seen };
  } finally {
    globalThis.fetch = original;
  }
}

test('AC-MAT-04-13: each failure maps to one fixed kind with its lookup code', async () => {
  const error = (code: string) => ({
    error: { code, message: 'server text' },
    meta: { correlation_id: 'c9' },
  });
  const cases: [Response | Error, string, string | null][] = [
    [answer(409, error('WAYBILL_MATCH_NOT_RUN')), 'not_matched', 'c9'],
    [answer(409, error('CONFLICT')), 'unknown', 'c9'],
    [answer(403, error('FORBIDDEN')), 'forbidden', 'c9'],
    [answer(404, error('RESOURCE_NOT_FOUND')), 'not_found', 'c9'],
    [answer(401, error('SESSION_INVALID')), 'expired', 'c9'],
    [answer(400, error('VALIDATION_ERROR')), 'unknown', 'c9'],
    [answer(503, null, { 'x-correlation-id': 'hdr-1' }), 'unknown', 'hdr-1'],
    [answer(200, { data: {}, meta: { correlation_id: 'c2' } }), 'unknown', 'c2'],
    [new TypeError('offline'), 'unknown', null],
  ];
  for (const [res, kind, cid] of cases) {
    const { page, seen } = await read(res);
    assert.ok(page instanceof StatusError, kind);
    assert.equal(page.kind, kind);
    assert.equal(page.correlationId, cid);
    assert.doesNotMatch(page.message, /server text/);
    if (!(res instanceof Error)) assert.deepEqual(seen.status, [res.status]);
  }
  const { page, seen } = await read(answer(200, body(staged)));
  assert.equal(page.page.items.length, 4);
  assert.equal(seen.init?.method, 'GET');
  assert.equal(seen.init?.body, undefined);
  assert.equal(seen.init?.cache, 'no-store');
});
