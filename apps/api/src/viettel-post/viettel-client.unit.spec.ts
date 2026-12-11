import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { VTP_PRODUCTION, viettelPostOrigin } from '@shipde/config';
import { receiptPdf } from '../attachments/pdf-content.fixture';
import { classify } from '../carrier-accounts/carrier-probe';
import { normalizeCarrierLabel, MAX_LABEL_BYTES } from '../labels/label-carrier-gateway';
import { ViettelPostClient } from './viettel-client';

const token = randomUUID();
const printCode = randomUUID();
const shopId = '21';
const store = {
  groupaddressId: 21,
  name: 'Test shop',
  phone: '000',
  address: 'Test street',
  provinceId: 4,
  districtId: 5,
  wardsId: 6,
};
const signal = new AbortController().signal;
const order = {
  carrier_code: 'VIETTEL_POST',
  environment: 'sandbox',
  merchant_id: randomUUID(),
  carrier_account_id: randomUUID(),
  tracking_code: 'VTP123',
  client_reference: 'SD' + randomUUID().replaceAll('-', '').toUpperCase(),
  recipient_address: { province: '1', district: '2', ward: '3', mapping_version: 'v1' },
  recipient: {
    recipient_name: 'Recipient',
    recipient_phone: '000',
    recipient_province: 'Province',
    recipient_address: 'Test address',
    recipient_ward: 'Ward',
    items: [{ name: 'Parcel', quantity: 2 }],
  },
  weight_gram: 500,
  length_cm: 10,
  width_cm: 7,
  height_cm: 4,
  fee_payer: 'SHOP',
  cod_vnd: 22000,
  declared_value_vnd: 30000,
  note: null,
};

const ok = (data: unknown, message = 'OK') =>
  Response.json({ status: 200, error: false, data, message });
function fixture(replies: (Response | Error)[], base?: string) {
  const calls: { url: URL; init: RequestInit; body?: Record<string, unknown> }[] = [];
  const client = new ViettelPostClient(
    base,
    async () => ({ token, shopId }),
    async (url, init) => {
      calls.push({
        url: new URL(url),
        init,
        body: init.body ? JSON.parse(String(init.body)) : undefined,
      });
      const reply = replies.shift();
      if (!reply || reply instanceof Error) throw reply ?? new Error('Unexpected request');
      return reply;
    }
  );
  return { calls, client };
}

test('create binds the selected inventory, route, offered service and stable order reference', async () => {
  for (const [payer, cod, payment] of [
    ['SHOP', 22000, 3],
    ['SHOP', 0, 1],
    ['RECIPIENT', 22000, 2],
    ['RECIPIENT', 0, 4],
  ] as const) {
    const f = fixture([
      ok([{ ...store, groupaddressId: 12 }, store]),
      Response.json([{ MA_DV_CHINH: 'VCN' }]),
      ok({ ORDER_NUMBER: 12345678 }),
    ]);
    assert.deepEqual(await f.client.create({ ...order, fee_payer: payer, cod_vnd: cod }), {
      kind: 'SUCCEEDED',
      waybill_code: '12345678',
    });
    assert.deepEqual(
      f.calls.map((c) => c.url.pathname),
      ['/v2/user/listInventory', '/v2/order/getPriceAll', '/v2/order/createOrder']
    );
    assert.deepEqual(
      f.calls.map((c) => c.init.method),
      ['GET', 'POST', 'POST']
    );
    for (const { url, init } of f.calls) {
      assert.equal(url.origin, 'https://partnerdev.viettelpost.vn');
      assert.equal(init.redirect, 'error');
      assert.equal(new Headers(init.headers).get('Token'), token);
      assert.ok(init.signal);
    }
    const body = f.calls[2].body;
    assert.equal(Object.hasOwn(body!, 'TYPE'), false);
    const quoteBody = { ...f.calls[1].body };
    delete quoteBody.TYPE;
    assert.deepEqual(body, {
      ...quoteBody,
      GROUPADDRESS_ID: 21,
      ORDER_NUMBER: order.client_reference,
      ORDER_SERVICE: 'VCN',
      ORDER_PAYMENT: payment,
      ORDER_NOTE: '',
      SENDER_FULLNAME: store.name,
      SENDER_PHONE: store.phone,
      SENDER_ADDRESS: store.address,
      RECEIVER_FULLNAME: 'Recipient',
      RECEIVER_PHONE: '000',
      RECEIVER_ADDRESS: 'Test address',
      PRODUCT_NAME: 'Parcel',
      PRODUCT_QUANTITY: 2,
      PRODUCT_LENGTH: 10,
      PRODUCT_WIDTH: 7,
      PRODUCT_HEIGHT: 4,
    });
    assert.deepEqual(f.calls[1].body, {
      SENDER_PROVINCE: 4,
      SENDER_DISTRICT: 5,
      SENDER_WARD: 6,
      RECEIVER_PROVINCE: 1,
      RECEIVER_DISTRICT: 2,
      RECEIVER_WARD: 3,
      PRODUCT_WEIGHT: 500,
      PRODUCT_PRICE: 30000,
      PRODUCT_TYPE: 'HH',
      MONEY_COLLECTION: cod,
      TYPE: 1,
      PRODUCT_LENGTH: 10,
      PRODUCT_WIDTH: 7,
      PRODUCT_HEIGHT: 4,
    });
  }
});

test('V3 create sends null districts for both mapped endpoints without a pickup appointment', async () => {
  const f = fixture([
    ok([{ ...store, provinceId: 36, districtId: null, wardsId: 51284 }]),
    ok([{ MA_DV_CHINH: 'VCN' }]),
    ok({ ORDER_NUMBER: 'VTP123' }),
  ]);
  const result = await f.client.create({
    ...order,
    recipient_address: { ...order.recipient_address, province: '1', ward: '49902', district: null },
  });
  assert.equal(result.kind, 'SUCCEEDED');
  for (const { body } of f.calls.slice(1)) {
    assert.equal(body?.SENDER_PROVINCE, 36);
    assert.equal(body?.SENDER_DISTRICT, null);
    assert.equal(body?.SENDER_WARD, 51284);
    assert.equal(body?.RECEIVER_PROVINCE, 1);
    assert.equal(body?.RECEIVER_DISTRICT, null);
    assert.equal(body?.RECEIVER_WARD, 49902);
    assert.equal(Object.hasOwn(body!, 'PICKUP_DATE'), false);
    assert.equal(Object.hasOwn(body!, 'PICKUP_CODE'), false);
  }
});

test('V3 create stops before price lookup if the selected inventory is legacy', async () => {
  const f = fixture([ok([store])]);
  const result = await f.client.create({
    ...order,
    recipient_address: { ...order.recipient_address, district: null },
  });
  assert.deepEqual(result, { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' });
  assert.equal(f.calls.length, 1);
});

test('missing service prevents create, missing waybill after submission leaves the result unknown', async () => {
  for (const [prices, expected, count] of [
    [[], 'NOT_SENT', 2],
    [[{ MA_DV_CHINH: 'VCN' }], 'OUTCOME_UNKNOWN', 3],
  ] as const) {
    const f = fixture([ok([store]), ok(prices), ok({})]);
    assert.equal((await f.client.create(order)).kind, expected);
    assert.equal(f.calls.length, count);
  }
});

test('inventory probe checks only the selected shop and never sends a token to a different environment', async () => {
  const f = fixture([ok([store])]);
  const input = { environment: 'sandbox', shopId, token };
  const found = await f.client.probe(input, signal);
  assert.equal(classify(found, shopId).next, 'ACTIVE');
  assert.equal(classify(found, '999').next, 'INVALID');
  assert.deepEqual(await f.client.probe({ ...input, environment: 'production' }, signal), {
    kind: 'UNAVAILABLE',
  });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url.pathname, '/v2/user/listInventory');
  assert.equal(viettelPostOrigin('https://partner.viettelpost.vn.example'), null);
});

test('cancel posts type 4 once and classifies HTTP and VTP outcomes without exposing provider messages', async () => {
  for (const [reply, expected] of [
    [ok(null), { kind: 'SUCCEEDED' }],
    [ok({ ORDER_NUMBER: 'another' }), { kind: 'OUTCOME_UNKNOWN' }],
    // D7: only `data: null` or this waybill's row acknowledges the cancel.
    [ok({ ORDER_NUMBER: order.tracking_code }), { kind: 'SUCCEEDED' }],
    [ok(true), { kind: 'OUTCOME_UNKNOWN' }],
    [ok([{ ORDER_NUMBER: order.tracking_code }]), { kind: 'OUTCOME_UNKNOWN' }],
    [Response.json({ status: 200, error: false, message: 'OK' }), { kind: 'OUTCOME_UNKNOWN' }],
    // D5: an unlisted business refusal may still have applied, so it reconciles.
    [
      Response.json({ status: 400, error: true, message: 'Invalid payment' }),
      { kind: 'OUTCOME_UNKNOWN' },
    ],
    [
      Response.json({ status: 401, error: true, message: token }),
      { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' },
    ],
    [
      new Response(token, { status: 403 }),
      { kind: 'REJECTED', failure_code: 'CARRIER_AUTH_REQUIRED' },
    ],
    [new Response(token, { status: 502 }), { kind: 'OUTCOME_UNKNOWN' }],
    [Response.json({ status: 504, error: true }), { kind: 'OUTCOME_UNKNOWN' }],
    [ok({ ORDER_NUMBER: order.tracking_code }, token), { kind: 'OUTCOME_UNKNOWN' }],
    [new Error(token), { kind: 'OUTCOME_UNKNOWN' }],
  ] as const) {
    const f = fixture([reply]);
    assert.deepEqual(await f.client.cancel(order, signal), expected);
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].url.pathname, '/v2/order/UpdateOrder');
    assert.deepEqual(f.calls[0].body, { TYPE: 4, ORDER_NUMBER: order.tracking_code });
  }
});

test('deadline aborts the fetch and leaves a submitted cancel unknown', async () => {
  let sent = 0;
  const client = new ViettelPostClient(
    undefined,
    async () => ({ token, shopId }),
    async (_url, init) => {
      sent++;
      return new Promise((_resolve, reject) =>
        init.signal!.addEventListener('abort', () => reject(new Error(token)), { once: true })
      );
    },
    20
  );
  assert.deepEqual(await client.cancel(order, signal), { kind: 'OUTCOME_UNKNOWN' });
  assert.equal(sent, 1);
});

test('print code exchange serves an inspected PDF from the matching report host without forwarding credentials', async () => {
  const pdf = receiptPdf();
  for (const base of [undefined, VTP_PRODUCTION]) {
    const f = fixture(
      [
        ok(null, printCode),
        new Response(new Uint8Array(pdf), { headers: { 'Content-Type': 'application/pdf' } }),
      ],
      base
    );
    const before = Date.now();
    const label = await f.client.label(
      { ...order, environment: base ? 'production' : 'sandbox' },
      signal
    );
    assert.equal(
      normalizeCarrierLabel(label, order.tracking_code)?.content_base64,
      pdf.toString('base64')
    );
    const [exchange, report] = f.calls;
    assert.equal(exchange.url.pathname, '/v2/order/printing-code');
    assert.deepEqual(exchange.body?.ORDER_ARRAY, [order.tracking_code]);
    assert.ok(Number(exchange.body?.EXPIRY_TIME) > before);
    assert.equal(
      report.url.origin,
      base ? 'https://digitalize.viettelpost.vn' : 'https://dev-release-print.viettelpost.vn'
    );
    assert.equal(report.url.pathname, '/DigitalizePrint/report.do');
    assert.equal(report.url.searchParams.get('bill'), printCode);
    assert.equal(report.init.redirect, 'error');
    assert.equal(report.init.headers, undefined);
    assert.equal(report.init.method, 'GET');
  }
});

test('HTML, invalid, oversized and credential-bearing reports take the normalized-label fallback', async () => {
  for (const report of [
    new Response('<html/>', { headers: { 'content-type': 'text/html' } }),
    new Response('%PDF-1.7\ninvalid', { headers: { 'content-type': 'application/pdf' } }),
    new Response('large', {
      headers: { 'content-type': 'application/pdf', 'content-length': String(MAX_LABEL_BYTES + 1) },
    }),
    new Response(new Uint8Array(receiptPdf('\n', false, printCode)), {
      headers: { 'content-type': 'application/pdf' },
    }),
  ]) {
    const f = fixture([ok(null, printCode), report]);
    assert.equal(
      normalizeCarrierLabel(await f.client.label(order, signal), order.tracking_code),
      null
    );
  }
});

test('D5: a createOrder refusal reconciles; a refusal before createOrder is final', async () => {
  const refusal = () => Response.json({ status: 400, error: true, message: 'Invalid phone' });
  const sent = fixture([ok([store]), ok([{ MA_DV_CHINH: 'VCN' }]), refusal()]);
  assert.deepEqual(await sent.client.create(order), { kind: 'OUTCOME_UNKNOWN' });
  assert.equal(sent.calls.length, 3);
  const early = fixture([refusal()]);
  assert.deepEqual(await early.client.create(order), {
    kind: 'REJECTED',
    failure_code: 'CARRIER_REJECTED',
  });
  assert.equal(early.calls.length, 1);
  const auth = fixture([
    ok([store]),
    ok([{ MA_DV_CHINH: 'VCN' }]),
    Response.json({ status: 401, error: true, message: 'Token invalid' }),
  ]);
  assert.deepEqual(await auth.client.create(order), {
    kind: 'REJECTED',
    failure_code: 'CARRIER_AUTH_REQUIRED',
  });
});

test('D6: a waybill counts only with our reference echo or none', async () => {
  for (const [data, expected] of [
    [{ ORDER_NUMBER: 'VTP123' }, 'SUCCEEDED'],
    [{ ORDER_NUMBER: 'VTP123', ORDER_REFERENCE: order.client_reference }, 'SUCCEEDED'],
    [{ ORDER_NUMBER: 'VTP123', ORDER_REFERENCE: 'SD' + '0'.repeat(32) }, 'OUTCOME_UNKNOWN'],
    [{ ORDER_NUMBER: 'VTP123', ORDER_REFERENCE: null }, 'OUTCOME_UNKNOWN'],
    [{ ORDER_NUMBER: 'VTP123', ORDER_REFERENCE: '' }, 'OUTCOME_UNKNOWN'],
    [{ ORDER_NUMBER: 'VTP123', ORDER_REFERENCE: 42 }, 'OUTCOME_UNKNOWN'],
    [{ ORDER_NUMBER: order.client_reference }, 'OUTCOME_UNKNOWN'],
  ] as const) {
    const f = fixture([ok([store]), ok([{ MA_DV_CHINH: 'VCN' }]), ok(data)]);
    const result = await f.client.create(order);
    assert.equal(result.kind, expected);
    if (expected === 'OUTCOME_UNKNOWN') assert.ok(!('waybill_code' in result));
  }
});

test('review 1276 #1: our own reference in any case is never accepted as the waybill', async () => {
  for (const number of [
    order.client_reference,
    order.client_reference.toLowerCase(),
    order.client_reference.slice(0, 10).toLowerCase() + order.client_reference.slice(10),
  ]) {
    const f = fixture([ok([store]), ok([{ MA_DV_CHINH: 'VCN' }]), ok({ ORDER_NUMBER: number })]);
    assert.deepEqual(await f.client.create(order), { kind: 'OUTCOME_UNKNOWN' });
  }
});

test('review 1276 #2: an inventory or pricing failure before createOrder is NOT_SENT', async () => {
  const notSent = { kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' };
  for (const replies of [
    [new Response(token, { status: 503 })],
    [new Response('not json', { status: 200 })],
    [Response.json({ status: 429, error: true })],
    [new Error('network down')],
    [ok({ not: 'a list' })],
    [ok([store]), new Response(token, { status: 503 })],
    [ok([store]), new Error('network down')],
    [ok([store]), ok({ not: 'a list' })],
    [ok([store]), ok([{ MA_DV_CHINH: '' }])],
  ]) {
    const f = fixture(replies);
    assert.deepEqual(await f.client.create(order), notSent);
    assert.ok(!f.calls.some((c) => c.url.pathname === '/v2/order/createOrder'));
  }
  // Once createOrder may have left, a failure stays unknown.
  const sent = fixture([ok([store]), ok([{ MA_DV_CHINH: 'VCN' }]), new Error('network down')]);
  assert.deepEqual(await sent.client.create(order), { kind: 'OUTCOME_UNKNOWN' });
  const late = fixture([
    ok([store]),
    ok([{ MA_DV_CHINH: 'VCN' }]),
    new Response(token, { status: 503 }),
  ]);
  assert.deepEqual(await late.client.create(order), { kind: 'OUTCOME_UNKNOWN' });
});
