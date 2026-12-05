import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  decodeHandover,
  decodeRequest,
  failureOf,
  getHandover,
  HandoverError,
  keepsKey,
  postHandover,
} from '@/features/pickup-handover/handover-api';
import { dropHeld, holdHandover, newKey, readHeld } from '@/features/pickup-handover/handover-key';

// FEAT-PUP-02 Slice B (AC-PUP-02-08): strict decoding, failure mapping and the held key (D9, D10).
const REQUEST = '00000000-0000-4000-8000-0000000000a1';
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const USER = '00000000-0000-4000-8000-0000000000f1';
const request = (extra: object = {}) => ({
  id: REQUEST,
  status: 'REQUESTED',
  carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
  carrier_code: 'GHN',
  warehouse_id: '00000000-0000-4000-8000-0000000000d1',
  pickup_date: '2026-12-04',
  shift: 'MORNING',
  window_start: '2026-12-04T01:00:00.000Z',
  window_end: '2026-12-04T05:00:00.000Z',
  shipment_ids: [S1, S2],
  created_by: USER,
  created_at: '2026-12-03T10:00:00.000Z',
  cancelled_at: null,
  cancelled_by: null,
  ...extra,
});
const handover = (extra: object = {}) => ({
  id: '00000000-0000-4000-8000-0000000000b1',
  pickup_request_id: REQUEST,
  status: 'PARTIAL',
  expected_count: 2,
  handed_over_count: 1,
  missing_count: 1,
  items: [
    { shipment_id: S1, outcome: 'HANDED_OVER' },
    { shipment_id: S2, outcome: 'MISSING' },
  ],
  recorded_by: USER,
  recorded_at: '2026-12-04T02:00:00.000Z',
  ...extra,
});
const envelope = (data: object, meta: object = { correlation_id: 'corr-1' }) => ({ data, meta });
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('accepts the closed request and handover answers for the request asked about', () => {
  assert.deepEqual(decodeRequest(envelope(request()), REQUEST.toUpperCase())?.data.shipment_ids, [
    S1,
    S2,
  ]);
  const decoded = decodeHandover(envelope(handover()), REQUEST);
  assert.equal(decoded?.data.status, 'PARTIAL');
  assert.equal(decoded?.correlationId, 'corr-1');
  const complete = handover({
    status: 'COMPLETE',
    handed_over_count: 2,
    missing_count: 0,
    items: [
      { shipment_id: S1, outcome: 'HANDED_OVER' },
      { shipment_id: S2, outcome: 'HANDED_OVER' },
    ],
  });
  assert.equal(decodeHandover(envelope(complete), REQUEST)?.data.status, 'COMPLETE');
  // FEAT-PUP-01 A2: handed-over and cancelled requests still decode.
  const handed = request({ status: 'HANDED_OVER' });
  assert.equal(decodeRequest(envelope(handed), REQUEST)?.data.status, 'HANDED_OVER');
  const cancelled = request({ status: 'CANCELLED', cancelled_at: '2026-12-03T11:00:00.000Z' });
  const decodedCancel = decodeRequest(envelope({ ...cancelled, cancelled_by: USER }), REQUEST);
  assert.equal(decodedCancel?.data.status, 'CANCELLED');
});

test('rejects off-contract answers, so expected against handed over is never guessed', () => {
  const other = '00000000-0000-4000-8000-0000000000a2';
  const badRequests: unknown[] = [
    envelope(request({ id: other })),
    envelope(request({ status: 'PICKED' })),
    envelope(request({ shipment_ids: [] })),
    envelope(request({ shipment_ids: [S1, S1] })),
    envelope(request({ extra: 1 })),
    envelope(request({ status: 'CANCELLED' })),
    envelope(request({ cancelled_at: '2026-12-03T11:00:00.000Z', cancelled_by: USER })),
    envelope(request(), { correlation_id: 'a b' }),
  ];
  for (const body of badRequests) assert.equal(decodeRequest(body, REQUEST), null);
  const badHandovers: unknown[] = [
    envelope(handover({ pickup_request_id: other })),
    envelope(handover({ status: 'COMPLETE' })),
    envelope(handover({ handed_over_count: 2 })),
    envelope(handover({ missing_count: 0 })),
    envelope(handover({ expected_count: 3 })),
    envelope(handover({ items: [{ shipment_id: S1, outcome: 'LOST' }] })),
    envelope(
      handover({
        items: [
          { shipment_id: S1, outcome: 'HANDED_OVER' },
          { shipment_id: S1, outcome: 'MISSING' },
        ],
      })
    ),
    envelope(handover({ recorded_at: 'yesterday' })),
    { data: handover() },
  ];
  for (const body of badHandovers) assert.equal(decodeHandover(body, REQUEST), null);
});

test('maps each error answer to its state; only an unknown outcome keeps the key', () => {
  const conflict = (code: string) => ({ error: { code, message: 'db detail' } });
  assert.equal(failureOf(401, null), 'expired');
  assert.equal(failureOf(403, null), 'forbidden');
  assert.equal(failureOf(404, null), 'not_found');
  assert.equal(failureOf(400, null), 'invalid');
  assert.equal(failureOf(409, conflict('PICKUP_NOT_DUE')), 'pickup_not_due');
  assert.equal(failureOf(409, conflict('HANDOVER_ALREADY_RECORDED')), 'handover_already_recorded');
  assert.equal(failureOf(409, conflict('HANDOVER_NOT_ALLOWED')), 'handover_not_allowed');
  assert.equal(failureOf(409, conflict('IDEMPOTENCY_CONFLICT')), 'idempotency_conflict');
  assert.equal(failureOf(409, conflict('PICKUP_NOT_OPEN')), 'pickup_not_open');
  assert.equal(failureOf(409, conflict('SOMETHING_NEW')), 'unavailable');
  assert.equal(failureOf(503, null), 'unavailable');
  assert.equal(keepsKey('unavailable'), true);
  for (const kind of ['idempotency_conflict', 'pickup_not_due', 'invalid', 'forbidden'] as const)
    assert.equal(keepsKey(kind), false);
});

test('records with the held key and ticked ids and decodes the 201 handover', async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    seen.push({ url, init });
    return new Response(JSON.stringify(envelope(handover())), { status: 201 });
  }) as typeof fetch;
  const key = newKey();
  const c = {
    token: 't1',
    requestId: REQUEST,
    onExpired: () => {},
    signal: new AbortController().signal,
  };
  const answer = await postHandover(c, key, [S1]);
  assert.equal(answer.data.missing_count, 1);
  assert.match(seen[0].url, new RegExp(`/api/v1/pickup-requests/${REQUEST}/handover$`));
  assert.equal(seen[0].init.method, 'POST');
  const headers = seen[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], key);
  assert.equal(headers.Authorization, 'Bearer t1');
  assert.deepEqual(JSON.parse(String(seen[0].init.body)), { handed_over_shipment_ids: [S1] });
});

test('a 404 handover read is not_found, a 401 ends the session, a network failure is unavailable', async () => {
  let expired = 0;
  const c = {
    token: 't1',
    requestId: REQUEST,
    onExpired: () => expired++,
    signal: new AbortController().signal,
  };
  const failing = async (status: number) => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: { code: 'X' }, meta: { correlation_id: 'c-9' } }), {
        status,
      })) as unknown as typeof fetch;
    return getHandover(c).catch((e: unknown) => e as HandoverError);
  };
  const missing = (await failing(404)) as HandoverError;
  assert.equal(missing.kind, 'not_found');
  assert.equal(missing.correlationId, 'c-9');
  assert.equal(((await failing(401)) as HandoverError).kind, 'expired');
  assert.equal(expired, 1);
  globalThis.fetch = (async () => {
    throw new TypeError('offline');
  }) as unknown as typeof fetch;
  const offline = await getHandover(c).catch((e: unknown) => e as HandoverError);
  assert.equal((offline as HandoverError).kind, 'unavailable');
});

test('holds one key per request with its ids and ignores tampered storage', () => {
  const store = new Map<string, string>();
  (globalThis as unknown as { window: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  };
  const key = newKey();
  assert.match(key, /^web-handover-[0-9a-f]{32}$/);
  holdHandover(REQUEST, { key, ids: [S1] });
  assert.deepEqual(readHeld(REQUEST.toUpperCase()), { key, ids: [S1] });
  store.set(`shipde_handover_key:${REQUEST}`, JSON.stringify({ key: 'other', ids: [S1] }));
  assert.equal(readHeld(REQUEST), null);
  store.set(`shipde_handover_key:${REQUEST}`, JSON.stringify({ key, ids: [S1, S1] }));
  assert.equal(readHeld(REQUEST), null);
  dropHeld(REQUEST);
  assert.equal(readHeld(REQUEST), null);
});
