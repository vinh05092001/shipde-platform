import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  CancelError,
  decodeCancel,
  failureOf,
  keepsKey,
  postCancel,
} from '@/features/shipment-cancel/cancel-api';
import { dropKey, holdKey, newKey, readKey } from '@/features/shipment-cancel/cancel-key';

// FEAT-SHP-06 Slice B (AC-SHP-06-08): strict decoding, failure mapping and the held key (D13, D14).
const SHIPMENT = '00000000-0000-4000-8000-000000000001';
const request = (extra: object = {}) => ({
  cancel_request_id: '00000000-0000-4000-8000-0000000000aa',
  shipment_id: SHIPMENT,
  status: 'MANUAL_REQUIRED',
  failure_code: 'CARRIER_UNSUPPORTED',
  reason_code: 'CUSTOMER_REQUEST',
  attempt: 1,
  shipment_status: 'PICKING',
  next_action: 'CANCEL_ON_CARRIER_PORTAL',
  created_at: '2026-12-04T01:00:00.000Z',
  updated_at: '2026-12-04T01:00:00.000Z',
  ...extra,
});
const envelope = (data: object = request(), meta: object = { correlation_id: 'corr-1' }) => ({
  data,
  meta,
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('accepts the closed answer for the shipment that was asked about', () => {
  const decoded = decodeCancel(envelope(), SHIPMENT.toUpperCase());
  assert.equal(decoded?.request.status, 'MANUAL_REQUIRED');
  assert.equal(decoded?.correlationId, 'corr-1');
  const unknown = request({ status: 'OUTCOME_UNKNOWN', failure_code: null });
  assert.equal(
    decodeCancel(envelope(unknown), SHIPMENT)?.request.next_action,
    'CANCEL_ON_CARRIER_PORTAL'
  );
});

test('rejects off-contract answers', () => {
  const bad: [string, unknown][] = [
    [
      'another shipment',
      envelope(request({ shipment_id: '00000000-0000-4000-8000-000000000002' })),
    ],
    ['extra data key', envelope(request({ tracking_code: 'GHN1' }))],
    ['extra meta key', envelope(request(), { correlation_id: 'c', page: 1 })],
    ['unsafe correlation', envelope(request(), { correlation_id: 'a b' })],
    ['unknown status', envelope(request({ status: 'DONE' }))],
    ['unknown failure', envelope(request({ failure_code: 'TIMEOUT' }))],
    ['unknown reason', envelope(request({ reason_code: 'CHANGED_MIND' }))],
    ['attempt 0', envelope(request({ attempt: 0 }))],
    ['attempt 1001', envelope(request({ attempt: 1001 }))],
    ['unknown next action', envelope(request({ next_action: 'RESEND' }))],
    ['bad time', envelope(request({ updated_at: 'yesterday' }))],
    ['missing meta', { data: request() }],
    ['not an object', null],
  ];
  for (const [name, body] of bad) assert.equal(decodeCancel(body, SHIPMENT), null, name);
});

test('maps failures by status line and 409 code; only unknown or in-flight answers keep the key', () => {
  assert.equal(failureOf(401, null), 'expired');
  assert.equal(failureOf(403, { error: { code: 'SCOPE_FORBIDDEN' } }), 'forbidden');
  assert.equal(failureOf(404, null), 'not_found');
  assert.equal(failureOf(413, null), 'invalid');
  assert.equal(failureOf(409, { error: { code: 'CANCEL_IN_PROGRESS' } }), 'cancel_in_progress');
  assert.equal(
    failureOf(409, { error: { code: 'SHIPMENT_NOT_CANCELLABLE' } }),
    'shipment_not_cancellable'
  );
  assert.equal(failureOf(409, { error: { code: 'SOMETHING_NEW' } }), 'unavailable');
  assert.equal(failureOf(503, null), 'unavailable');
  assert.ok(keepsKey('unavailable') && keepsKey('cancel_in_progress'));
  for (const kind of ['forbidden', 'not_found', 'invalid', 'idempotency_conflict'] as const)
    assert.ok(!keepsKey(kind), kind);
});

test('sends the confirmation with the held key and never shows server text', async () => {
  const sent: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    sent.push({ url, init });
    return new Response(
      JSON.stringify({
        error: { code: 'X', message: 'db-host-7' },
        meta: { correlation_id: 'corr-9' },
      }),
      {
        status: 409,
      }
    );
  }) as typeof fetch;
  let expired = false;
  const caught = await postCancel(
    't',
    SHIPMENT,
    'web-cancel-k',
    'DUPLICATE',
    () => {
      expired = true;
    },
    new AbortController().signal
  ).catch((e: unknown) => e);
  assert.ok(caught instanceof CancelError);
  assert.equal(caught.kind, 'unavailable');
  assert.equal(caught.correlationId, 'corr-9');
  assert.ok(!caught.message.includes('db-host-7'));
  assert.ok(!expired);
  const headers = sent[0].init.headers as Record<string, string>;
  assert.equal(headers['Idempotency-Key'], 'web-cancel-k');
  assert.equal(sent[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(sent[0].init.body)), {
    confirm: true,
    reason_code: 'DUPLICATE',
  });
  assert.ok(sent[0].url.endsWith(`/api/v1/shipments/${SHIPMENT}/cancel`));
});

test('a 401 signs out from the status line', async () => {
  globalThis.fetch = (async () => new Response('{', { status: 401 })) as unknown as typeof fetch;
  let expired = false;
  const caught = await postCancel(
    't',
    SHIPMENT,
    'k',
    'OTHER',
    () => {
      expired = true;
    },
    new AbortController().signal
  ).catch((e: unknown) => e);
  assert.ok(expired);
  assert.equal((caught as CancelError).kind, 'expired');
});

test('the held key survives a reload and is dropped on demand', () => {
  const store = new Map<string, string>();
  (globalThis as { window?: unknown }).window = {
    sessionStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  };
  try {
    const key = newKey();
    assert.match(key, /^web-cancel-[0-9a-f]{32}$/);
    assert.notEqual(newKey(), key);
    holdKey(SHIPMENT, { key, reason: 'OUT_OF_STOCK' });
    assert.deepEqual(readKey(SHIPMENT.toUpperCase()), { key, reason: 'OUT_OF_STOCK' });
    store.set(`shipde_cancel_key:${SHIPMENT}`, JSON.stringify({ key: 'forged', reason: 'OTHER' }));
    assert.equal(readKey(SHIPMENT), null);
    dropKey(SHIPMENT);
    assert.equal(readKey(SHIPMENT), null);
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});
