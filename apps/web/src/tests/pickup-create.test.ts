import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { refusalLines } from '@/features/pickup-requests/create-labels';
import {
  bookableDates,
  CreateError,
  createRequest,
  decodeCreated,
  failureOf,
  keepsKey,
  parseIds,
} from '@/features/pickup-requests/pickup-create-api';
import { pickupSchedule } from '@/features/pickup-requests/pickup-schedule';
import {
  dropHeldCreate,
  holdCreate,
  keyFor,
  readHeldCreate,
} from '@/features/pickup-requests/pickup-create-key';

// FEAT-PUP-01 Slice B2 (AC-PUP-01-09, AC-PUP-01-15): the create call, its strict answer, the held
// Idempotency-Key and the fixed refusal sentences.
const S1 = '00000000-0000-4000-8000-000000000001';
const S2 = '00000000-0000-4000-8000-000000000002';
const R1 = '00000000-0000-4000-8000-0000000000a1';
const USER = '00000000-0000-4000-8000-0000000000f1';
const INPUT = { ids: [S1, S2], date: '2026-12-05', shift: 'MORNING' as const };
const KEY = `web-pickup-${'ab'.repeat(16)}`;
const created = (extra: object = {}) => ({
  data: {
    id: R1,
    status: 'REQUESTED',
    carrier_account_id: '00000000-0000-4000-8000-0000000000c1',
    carrier_code: 'GHN',
    warehouse_id: '00000000-0000-4000-8000-0000000000d1',
    pickup_date: '2026-12-05',
    shift: 'MORNING',
    window_start: '2026-12-05T01:00:00.000Z',
    window_end: '2026-12-05T05:00:00.000Z',
    shipment_ids: [S2, S1],
    created_by: USER,
    created_at: '2026-12-04T03:00:00.000Z',
    cancelled_at: null,
    cancelled_by: null,
    ...extra,
  },
  meta: { correlation_id: 'corr-201' },
});

const realFetch = globalThis.fetch;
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
const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  sessionStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  },
};
afterEach(() => {
  globalThis.fetch = realFetch;
  store.clear();
});
const call = (onExpired = () => {}) => ({
  token: 't1',
  onExpired,
  signal: new AbortController().signal,
});

test('AC-09: posts the ids, date and shift with the key and decodes the recorded request', async () => {
  answer(201, created());
  const done = await createRequest(call(), KEY, INPUT);
  assert.equal(done.data.status, 'REQUESTED');
  assert.equal(done.data.window_start, '2026-12-05T01:00:00.000Z');
  assert.equal(done.correlationId, 'corr-201');
  assert.equal(new URL(sent[0].url).pathname, '/api/v1/pickup-requests');
  assert.equal(sent[0].init.method, 'POST');
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], KEY);
  assert.equal(headers.Authorization, 'Bearer t1');
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), {
    shipment_ids: [S1, S2],
    pickup_date: '2026-12-05',
    shift: 'MORNING',
  });
});

test('AC-09: an answer for other shipments, shift, status or shape is not a recorded request', () => {
  assert.ok(decodeCreated(created(), INPUT));
  const bad = [
    created({ shipment_ids: [S1] }),
    created({ shift: 'EVENING' }),
    created({ pickup_date: '2026-12-06' }),
    created({ status: 'CANCELLED', cancelled_at: '2026-12-04T03:00:00.000Z', cancelled_by: USER }),
    created({ extra: 1 }),
    { data: created().data, meta: {} },
  ];
  for (const body of bad) assert.equal(decodeCreated(body, INPUT), null);
});

test('AC-15: parses one id per line or comma, drops repeats, refuses bad or too many', () => {
  assert.deepEqual(parseIds(`${S1}\n${S2}, ${S1.toUpperCase()}\n`), [S1, S2]);
  assert.equal(parseIds(''), null);
  assert.equal(parseIds(`${S1}\nnot-an-id`), null);
  const many = Array.from(
    { length: 101 },
    (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
  );
  assert.equal(parseIds(many.join('\n')), null);
  assert.equal(parseIds(many.slice(0, 100).join('\n'))?.length, 100);
  assert.deepEqual(bookableDates('2026-12-30'), [
    ...['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02'],
    ...['2027-01-03', '2027-01-04', '2027-01-05'],
  ]);
});

test('AC-15: the same batch reuses the held key across a remount; a changed shift takes a new one', () => {
  holdCreate({ key: KEY, ...INPUT });
  const held = readHeldCreate();
  assert.deepEqual(held, { key: KEY, ...INPUT });
  assert.equal(keyFor(held, { ...INPUT, ids: [S2.toUpperCase(), S1] }), KEY);
  const other = keyFor(held, { ...INPUT, shift: 'AFTERNOON' });
  assert.notEqual(other, KEY);
  assert.match(other, /^web-pickup-[0-9a-f]{32}$/);
  assert.notEqual(keyFor(null, INPUT), KEY);
  dropHeldCreate();
  assert.equal(readHeldCreate(), null);
  for (const bad of [
    { key: 'x', ...INPUT },
    { key: KEY, ...INPUT, ids: [S1, S1] },
    { key: KEY, ...INPUT, shift: 'NIGHT' },
  ]) {
    store.set('shipde_pickup_create_key', JSON.stringify(bad));
    assert.equal(readHeldCreate(), null);
  }
});

test('AC-15: only a lost answer or a 401 keeps the key; refusals map by status and code', async () => {
  assert.equal(failureOf(409, { error: { code: 'PICKUP_NOT_ALLOWED' } }), 'not_allowed');
  assert.equal(
    failureOf(409, { error: { code: 'PICKUP_ALREADY_REQUESTED' } }),
    'already_requested'
  );
  assert.equal(failureOf(409, { error: { code: 'IDEMPOTENCY_CONFLICT' } }), 'idempotency_conflict');
  assert.equal(failureOf(409, { error: { code: 'OTHER' } }), 'unavailable');
  assert.equal(failureOf(413, null), 'invalid');
  assert.equal(failureOf(503, null), 'unavailable');
  for (const kind of ['unavailable', 'expired'] as const) assert.equal(keepsKey(kind), true);
  for (const kind of [
    'invalid',
    'forbidden',
    'not_found',
    'not_allowed',
    'already_requested',
  ] as const)
    assert.equal(keepsKey(kind), false);
  let expired = 0;
  answer(401, { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'corr-401' } });
  await assert.rejects(
    createRequest(
      call(() => expired++),
      KEY,
      INPUT
    ),
    (e: unknown) => e instanceof CreateError && e.kind === 'expired'
  );
  assert.equal(expired, 1);
  answer(201, created({ shift: 'EVENING' }));
  await assert.rejects(
    createRequest(call(), KEY, INPUT),
    (e: unknown) =>
      e instanceof CreateError && e.kind === 'unavailable' && e.correlationId === 'corr-201'
  );
});

test('AC-15: refused shipments are named by submitted index with fixed text, never the server text', async () => {
  const fields = [
    { field: 'shipment_ids[1]', code: 'ALREADY_REQUESTED', message: 'secret A' },
    { field: 'shipment_ids[0]', code: 'NOT_AWAITING_PICKUP', message: 'secret B' },
  ];
  answer(409, {
    error: { code: 'PICKUP_NOT_ALLOWED', message: 'secret', fields },
    meta: { correlation_id: 'corr-409' },
  });
  const error = await createRequest(call(), KEY, INPUT).catch((e: unknown) => e);
  assert.ok(error instanceof CreateError && error.kind === 'not_allowed');
  const lines = refusalLines(error.refusals, INPUT.ids);
  assert.deepEqual(lines, [
    'Vận đơn số 2: đã có yêu cầu lấy hàng đang mở.',
    'Vận đơn số 1: không còn chờ lấy hàng.',
  ]);
  assert.ok(!lines.join(' ').includes('secret'));
  const mixed = refusalLines(
    [
      { field: 'shipment_ids', code: 'MIXED_WAREHOUSE' },
      { field: 'shift', code: 'WINDOW_PASSED' },
      { field: 'body', code: 'SOMETHING_NEW' },
    ],
    INPUT.ids
  );
  assert.equal(mixed[0], 'Các vận đơn phải cùng một kho lấy hàng.');
  assert.match(mixed[1], /^Ca lấy hàng này đã kết thúc/);
  assert.match(mixed[2], /^Có thông tin chưa hợp lệ/);
});

test('pickup defaults use Vietnam time and close each shift at its end', () => {
  const cases = [
    ['04:59:59', '2026-12-04', 'MORNING'],
    ['05:00:00', '2026-12-04', 'AFTERNOON'],
    ['06:00:00', '2026-12-04', 'AFTERNOON'],
    ['10:00:00', '2026-12-04', 'EVENING'],
    ['14:00:00', '2026-12-05', 'MORNING'],
    ['17:00:00', '2026-12-05', 'MORNING'],
  ];
  for (const [time, date, shift] of cases) {
    const schedule = pickupSchedule(new Date(`2026-12-04T${time}Z`));
    assert.deepEqual(schedule.slot, { date, shift });
  }
  const now = new Date('2026-12-04T06:00:00Z');
  const today = pickupSchedule(now, { date: '2026-12-04', shift: 'MORNING' });
  assert.deepEqual(today.shifts, ['AFTERNOON', 'EVENING']);
  assert.equal(today.slot.shift, 'AFTERNOON');
  assert.deepEqual(pickupSchedule(now, { date: '2026-12-05', shift: 'MORNING' }).shifts, [
    'MORNING',
    'AFTERNOON',
    'EVENING',
  ]);
  assert.equal(
    pickupSchedule(new Date('2026-12-04T14:00:00Z')).dates.includes('2026-12-04'),
    false
  );
});
