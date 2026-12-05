import * as assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import {
  decodeOrderView,
  getOrderView,
  OrderViewError,
  orderFailureOf,
} from '@/features/order-ingestion/order-view-api';

// FEAT-SRC-02 Slice B2 (AC-SRC-02-10): a result row's order read over getOrder (D24, D25).
const ORDER = '00000000-0000-4000-8000-0000000000c1';
const order = (extra: object = {}) => ({
  id: ORDER,
  source_system: 'SAPO',
  source_order_code: 'DH-1',
  warehouse_id: null,
  branch_id: null,
  recipient: { name: 'Nguyễn Văn A', phone: '091****678' },
  address: { line1: '***', province: 'Hà Nội', district: null, ward: 'Phúc Xá', canonical: null },
  items: [{ line_no: 1, name: 'Áo', sku: null, quantity: 2 }, { line_no: 2 }],
  parcels: [],
  expected_cod_vnd: 150000,
  fee_payer: 'RECIPIENT',
  note: null,
  created_by: null,
  created_at: '2026-12-04T08:15:00.000Z',
  version: 1,
  pii_masked: true,
  ...extra,
});
const envelope = (data: object = order(), meta: object = { correlation_id: 'corr-1' }) => ({
  data,
  meta,
});
const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test('a contract answer for the requested order decodes to its shown fields, as served', () => {
  const decoded = decodeOrderView(envelope(order({ later_field: 'x' })), ORDER);
  assert.deepEqual(decoded, {
    order: {
      id: ORDER,
      source_system: 'SAPO',
      source_order_code: 'DH-1',
      recipient: { name: 'Nguyễn Văn A', phone: '091****678' },
      address: { line1: '***', province: 'Hà Nội', district: null, ward: 'Phúc Xá' },
      expected_cod_vnd: 150000,
      item_count: 2,
      created_at: '2026-12-04T08:15:00.000Z',
      pii_masked: true,
    },
    correlationId: 'corr-1',
  });
});

test('another order, an unsafe correlation id or a wrongly typed shown field is off-contract', () => {
  const off: unknown[] = [
    null,
    { data: order() },
    envelope(order(), { correlation_id: '0912 345 678' }),
    envelope(order({ id: '00000000-0000-4000-8000-0000000000c2' })),
    envelope(order({ expected_cod_vnd: 1.5 })),
    envelope(order({ expected_cod_vnd: '150000' })),
    envelope(order({ created_at: '04/12/2026' })),
    envelope(order({ pii_masked: undefined })),
    envelope(order({ items: null })),
    envelope(order({ recipient: { name: 'A', phone: 912345678 } })),
    envelope(order({ address: { line1: '***', province: 'HN', district: 7, ward: null } })),
    envelope(order({ source_order_code: undefined })),
  ];
  for (const body of off) assert.equal(decodeOrderView(body, ORDER), null, JSON.stringify(body));
});

test('401, 403 and 404 have their own states; every other status is unavailable', () => {
  assert.equal(orderFailureOf(401), 'expired');
  assert.equal(orderFailureOf(403), 'forbidden');
  assert.equal(orderFailureOf(404), 'not_found');
  for (const status of [0, 400, 409, 500, 503]) assert.equal(orderFailureOf(status), 'unavailable');
});

function stub(status: number, body: unknown, correlation = 'corr-h') {
  const calls: { url: string; init: RequestInit }[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', 'x-correlation-id': correlation },
    });
  }) as typeof fetch;
  return calls;
}

const failure = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (error) {
    assert.ok(error instanceof OrderViewError);
    return { kind: error.kind, correlationId: error.correlationId };
  }
  assert.fail('expected a failure');
};

test('getOrderView reads the order with the session token and maps each failure', async () => {
  const calls = stub(200, envelope());
  const signal = new AbortController().signal;
  const ok = await getOrderView('tok', ORDER, () => assert.fail('not expired'), signal);
  assert.equal(ok.order.source_order_code, 'DH-1');
  assert.ok(calls[0].url.endsWith(`/api/v1/orders/${ORDER}`));
  assert.equal(calls[0].init.method, 'GET');
  assert.equal(calls[0].init.body, undefined);
  assert.equal((calls[0].init.headers as Record<string, string>).Authorization, 'Bearer tok');

  stub(404, { error: { code: 'NOT_FOUND', message: 'secret' } });
  assert.deepEqual(await failure(getOrderView('tok', ORDER, () => {}, signal)), {
    kind: 'not_found',
    correlationId: 'corr-h',
  });
  let expired = 0;
  stub(401, { error: { code: 'SESSION_INVALID' }, meta: { correlation_id: 'corr-401' } });
  assert.deepEqual(await failure(getOrderView('tok', ORDER, () => expired++, signal)), {
    kind: 'expired',
    correlationId: 'corr-401',
  });
  assert.equal(expired, 1);
  stub(200, envelope(order({ id: '00000000-0000-4000-8000-0000000000c9' })));
  assert.equal((await failure(getOrderView('tok', ORDER, () => {}, signal))).kind, 'unavailable');
  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as unknown as typeof fetch;
  assert.deepEqual(await failure(getOrderView('tok', ORDER, () => {}, signal)), {
    kind: 'unavailable',
    correlationId: null,
  });
  const none = stub(200, envelope());
  assert.equal(
    (await failure(getOrderView('tok', '../admin', () => {}, signal))).kind,
    'not_found'
  );
  assert.equal(none.length, 0);
});
