import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  cancelRequest,
  decodePage,
  failureOf,
  isDate,
  listRequests,
  listWarehouseOptions,
  PickupListError,
  vietnamToday,
} from '@/features/pickup-requests/pickup-list-api';

// FEAT-PUP-01 Slice B1 (AC-PUP-01-13, AC-PUP-01-14): strict list decoding, query and cancel calls.
const R1 = '00000000-0000-4000-8000-0000000000a1';
const R2 = '00000000-0000-4000-8000-0000000000a2';
const USER = '00000000-0000-4000-8000-0000000000f1';
const WAREHOUSE = '00000000-0000-4000-8000-0000000000d1';
const OTHER_WAREHOUSE = '00000000-0000-4000-8000-0000000000d2';
const QUERY = { date: '2026-12-04', status: null };
const request = (id: string, extra: object = {}) => ({
  id,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
  carrier_code: 'GHN',
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  pickup_date: '2026-12-04',
  shift: 'MORNING',
  window_start: '2026-12-04T01:00:00.000Z',
  window_end: '2026-12-04T05:00:00.000Z',
  shipment_ids: ['00000000-0000-4000-8000-000000000001'],
  created_by: USER,
  created_at: '2026-12-03T10:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
  ...extra,
});
const cancelled = (id: string) =>
  request(id, {
    status: 'CANCELLED',
    cancelled_at: '2026-12-04T00:30:00.000Z',
    cancelled_by: USER,
  });
const page = (data: object[], next: string | null = null, meta: object = {}) => ({
  data,
  meta: { correlation_id: 'corr-1', next_cursor: next, ...meta },
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

const sent: { url: string; init: RequestInit }[] = [];
function answer(status: number, body: unknown) {
  sent.length = 0;
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-correlation-id': 'corr-h' },
    });
  }) as typeof fetch;
}
const call = (onExpired = () => {}) => ({
  token: 't1',
  onExpired,
  signal: new AbortController().signal,
});

test('AC-13: decodes a page of the asked date with its cursor, through the handover decoder', () => {
  const decoded = decodePage(page([request(R1), cancelled(R2)], 'abc_-1'), QUERY);
  assert.deepEqual(
    decoded?.items.map((i) => i.status),
    ['REQUESTED', 'CANCELLED']
  );
  assert.equal(decoded?.nextCursor, 'abc_-1');
  assert.equal(decoded?.correlationId, 'corr-1');
  assert.deepEqual(decodePage(page([]), QUERY)?.items, []);
});

test('AC-13: refuses a page that is open, off-date, off-status, repeated or badly shaped', () => {
  const bad = [
    page([request(R1, { extra: 1 })]),
    page([request(R1, { pickup_date: '2026-12-05' })]),
    page([request(R1), request(R1.toUpperCase())]),
    page([request(R1, { status: 'CANCELLED' })]),
    page([request(R1)], 'not a cursor!'),
    page([request(R1)], null, { extra: true }),
    { data: [request(R1)], meta: { correlation_id: 'corr-1' } },
    { ...page([]), extra: 1 },
  ];
  for (const body of bad) assert.equal(decodePage(body, QUERY), null);
  assert.equal(decodePage(page([request(R1)]), { ...QUERY, status: 'HANDED_OVER' }), null);
});

test('AC-13/14: maps failures by status line and the cancel conflict by code', () => {
  assert.equal(failureOf(400, null), 'invalid');
  assert.equal(failureOf(401, null), 'expired');
  assert.equal(failureOf(403, null), 'forbidden');
  assert.equal(failureOf(404, null), 'not_found');
  assert.equal(
    failureOf(409, { error: { code: 'PICKUP_CANCEL_NOT_ALLOWED' } }),
    'cancel_not_allowed'
  );
  assert.equal(failureOf(409, { error: { code: 'OTHER' } }), 'unavailable');
  assert.equal(failureOf(500, null), 'unavailable');
});

test('AC-13: the list sends date, status and cursor as query parameters with the session', async () => {
  answer(200, page([request(R1)]));
  await listRequests(call(), { date: '2026-12-04', status: 'REQUESTED' }, 'cur_1');
  const url = new URL(sent[0].url);
  assert.equal(url.pathname, '/api/v1/pickup-requests');
  assert.deepEqual(Object.fromEntries(url.searchParams), {
    pickup_date: '2026-12-04',
    status: 'REQUESTED',
    cursor: 'cur_1',
  });
  assert.equal(sent[0].init.method, 'GET');
  assert.equal((sent[0].init.headers as Record<string, string>).Authorization, 'Bearer t1');
});

test('AC-13: a 401 signs out and an undecodable page is unavailable with its lookup code', async () => {
  let expired = 0;
  answer(401, { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'corr-401' } });
  await assert.rejects(
    listRequests(
      call(() => expired++),
      QUERY,
      null
    ),
    (e: unknown) => e instanceof PickupListError && e.kind === 'expired'
  );
  assert.equal(expired, 1);
  answer(200, page([request(R1, { status: 'SUBMITTED' })]));
  await assert.rejects(
    listRequests(call(), QUERY, null),
    (e: unknown) =>
      e instanceof PickupListError && e.kind === 'unavailable' && e.correlationId === 'corr-1'
  );
});

test('AC-16: the warehouse filter travels with the cursor and rejects a mismatched warehouse', async () => {
  const query = { ...QUERY, warehouseId: WAREHOUSE };
  answer(200, page([request(R1)]));
  await listRequests(call(), query, 'cur_1');
  assert.deepEqual(Object.fromEntries(new URL(sent[0].url).searchParams), {
    pickup_date: '2026-12-04',
    warehouse_id: WAREHOUSE,
    cursor: 'cur_1',
  });
  assert.equal(decodePage(page([request(R2, { warehouse_id: OTHER_WAREHOUSE })]), query), null);
});

test('AC-16: the warehouse directory is unpaged and rejects a row from another shop', async () => {
  const row = { id: WAREHOUSE, name: 'Kho Quận 7', code: 'WH-Q7', merchant_id: 'shop-a' };
  const meta = { limit: null, page: 1, total: 1, correlation_id: 'corr-warehouses' };
  answer(200, { success: true, data: [row], meta });
  assert.deepEqual(await listWarehouseOptions(call(), 'shop-a'), [
    { id: WAREHOUSE, name: 'Kho Quận 7', code: 'WH-Q7' },
  ]);
  assert.equal(new URL(sent[0].url).pathname, '/api/v1/warehouses');
  assert.equal(new URL(sent[0].url).search, '');
  assert.equal(sent[0].init.cache, 'no-store');
  await assert.rejects(
    listWarehouseOptions(call(), 'shop-b'),
    (error: unknown) => error instanceof PickupListError && error.kind === 'unavailable'
  );
});

test('AC-14: cancel posts no body and no Idempotency-Key and accepts only CANCELLED for its id', async () => {
  answer(200, { data: cancelled(R1), meta: { correlation_id: 'corr-c' } });
  const done = await cancelRequest(call(), R1);
  assert.equal(done.data.status, 'CANCELLED');
  assert.equal(new URL(sent[0].url).pathname, `/api/v1/pickup-requests/${R1}/cancel`);
  assert.equal(sent[0].init.method, 'POST');
  assert.equal(sent[0].init.body, undefined);
  const headers = sent[0].init.headers as Record<string, string>;
  assert.deepEqual(Object.keys(headers).sort(), ['Accept', 'Authorization']);
  for (const body of [request(R1), cancelled(R2)]) {
    answer(200, { data: body, meta: { correlation_id: 'corr-c' } });
    await assert.rejects(
      cancelRequest(call(), R1),
      (e: unknown) => e instanceof PickupListError && e.kind === 'unavailable'
    );
  }
  answer(409, { error: { code: 'PICKUP_CANCEL_NOT_ALLOWED', message: 'secret' }, meta: {} });
  await assert.rejects(
    cancelRequest(call(), R1),
    (e: unknown) =>
      e instanceof PickupListError &&
      e.kind === 'cancel_not_allowed' &&
      e.correlationId === 'corr-h' &&
      !e.message.includes('secret')
  );
});

test('AC-13: today is the Vietnam calendar date and only real dates are accepted', () => {
  assert.equal(vietnamToday(new Date('2026-12-03T16:59:59.000Z')), '2026-12-03');
  assert.equal(vietnamToday(new Date('2026-12-03T17:00:00.000Z')), '2026-12-04');
  assert.equal(isDate('2026-12-04'), true);
  for (const v of ['2026-02-30', '2026-13-01', '', '04/12/2026']) assert.equal(isDate(v), false);
});
