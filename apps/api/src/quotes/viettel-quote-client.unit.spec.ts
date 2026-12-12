import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ViettelPostClient } from '../viettel-post/viettel-client';
import { AdapterUnavailableError, InvalidCarrierQuoteResponseError } from './carrier-quote-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import type { QuoteAddressIds } from './quote-address';
import type { LiveQuoteRequest } from './quote-input';

const signal = new AbortController().signal;
const testToken = 'not-a-real-carrier-token';
const account = {
  id: 'account',
  merchant_id: 'merchant',
  carrier_code: 'VIETTEL_POST',
  environment: 'sandbox',
} as const;
const address: QuoteAddressIds = {
  origin: { province: '36', district: null, ward: '51284', mapping_version: 'v3' },
  destination: { province: '1', district: null, ward: '49902', mapping_version: 'v3' },
};
const request = {
  origin: { province_code: '01', district_code: null, ward_code: '00001' },
  destination: { province_code: '02', district_code: null, ward_code: '00002' },
  parcel: { weight_gram: 500, length_cm: 10, width_cm: 7, height_cm: 4, declared_value_vnd: 30000 },
  cod_amount_vnd: 22000,
  service_codes: ['VTP_VCN'],
  account_ids: null,
} satisfies LiveQuoteRequest;

function fixture(replies: Response[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  const opens: unknown[] = [];
  const transport = new ViettelPostClient(
    'https://partnerdev.viettelpost.vn',
    async (target, mutation) => {
      opens.push({ target, mutation });
      return { token: testToken, shopId: '21' };
    },
    async (url, init) => {
      calls.push({ url, init });
      const next = replies.shift();
      assert.ok(next, 'unexpected carrier call');
      return next;
    }
  );
  return {
    calls,
    opens,
    transport,
    client: dispatchCarrierQuotes('live', null, { viettel: transport }),
  };
}

test('dispatch prices the requested VTP service using mapped V3 IDs and the payable total', async () => {
  const f = fixture([
    Response.json([{ MA_DV_CHINH: 'VCN', GIA_CUOC: 24000 }, { MA_DV_CHINH: 'VHT' }]),
    Response.json({ status: 200, error: false, data: { MONEY_TOTAL: 27000 } }),
  ]);
  assert.deepEqual(await f.client.quote(account, request, signal, address), {
    kind: 'QUOTED',
    options: [{ service_code: 'VTP_VCN', total_fee_vnd: 27000, expires_at: null }],
  });
  assert.deepEqual(f.opens, [
    {
      target: {
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: account.environment,
      },
      mutation: false,
    },
  ]);
  assert.deepEqual(
    f.calls.map(({ url }) => url),
    [
      'https://partnerdev.viettelpost.vn/v2/order/getPriceAll',
      'https://partnerdev.viettelpost.vn/v2/order/getPrice',
    ]
  );
  for (const { init } of f.calls) {
    assert.equal(init.method, 'POST');
    assert.equal(new Headers(init.headers).get('Token'), testToken);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal);
  }
  const parcel = {
    SENDER_PROVINCE: 36,
    SENDER_DISTRICT: null,
    SENDER_WARD: 51284,
    RECEIVER_PROVINCE: 1,
    RECEIVER_DISTRICT: null,
    RECEIVER_WARD: 49902,
    PRODUCT_TYPE: 'HH',
    PRODUCT_WEIGHT: 500,
    PRODUCT_LENGTH: 10,
    PRODUCT_WIDTH: 7,
    PRODUCT_HEIGHT: 4,
    PRODUCT_PRICE: 30000,
    MONEY_COLLECTION: 22000,
  };
  assert.deepEqual(JSON.parse(String(f.calls[0].init.body)), { ...parcel, TYPE: 1 });
  assert.deepEqual(JSON.parse(String(f.calls[1].init.body)), {
    ...parcel,
    NATIONAL_TYPE: 1,
    ORDER_SERVICE: 'VCN',
    ORDER_SERVICE_ADD: '',
  });
});

test('missing transport and unsupported address/environment never open the vault', async () => {
  const f = fixture([]);
  await assert.rejects(
    dispatchCarrierQuotes('live', null).quote(account, request, signal, address),
    AdapterUnavailableError
  );
  assert.equal(
    (await f.client.quote({ ...account, environment: 'production' }, request, signal, address))
      .kind,
    'UNSUPPORTED'
  );
  const legacy = { ...address, origin: { ...address.origin, district: '99' } };
  assert.deepEqual(await f.client.quote(account, request, signal, legacy), {
    kind: 'UNSUPPORTED',
    reason_code: 'ADDRESS_FORMAT_UNSUPPORTED',
  });
  const aborted = AbortSignal.abort();
  await assert.rejects(f.client.quote(account, request, aborted, address), { name: 'AbortError' });
  assert.deepEqual(f.opens, []);
  assert.deepEqual(f.calls, []);
});

test('auth, empty service list and malformed price stay distinct', async () => {
  const auth = fixture([new Response(null, { status: 401 })]);
  assert.deepEqual(await auth.client.quote(account, request, signal, address), {
    kind: 'ACCOUNT_ACTION_REQUIRED',
    reason_code: 'CARRIER_AUTH_REQUIRED',
  });
  const empty = fixture([Response.json([])]);
  assert.deepEqual(await empty.client.quote(account, request, signal, address), {
    kind: 'UNSUPPORTED',
    reason_code: 'ROUTE_NOT_SERVED',
  });
  for (const message of ['Cân nặng không hợp lệ', testToken]) {
    const refused = fixture([Response.json({ status: 400, error: true, message })]);
    assert.deepEqual(await refused.client.quote(account, request, signal, address), {
      kind: 'UNKNOWN_ERROR',
      reason_code: 'PROVIDER_ERROR',
      ...(message !== testToken && { refusal_message: message }),
    });
  }
  const bad = fixture([
    Response.json([{ MA_DV_CHINH: 'VCN', GIA_CUOC: 20000 }]),
    Response.json({ status: 200, error: false, data: { MONEY_TOTAL: '21000' } }),
  ]);
  await assert.rejects(
    bad.client.quote(account, request, signal, address),
    InvalidCarrierQuoteResponseError
  );
});
