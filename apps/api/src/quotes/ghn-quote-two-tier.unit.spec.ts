import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GHN_STAGING } from '@shipde/config';
import { GHN_QUOTE_PATH, GhnClient } from '../ghn/ghn-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import type { CarrierQuoteClient, QuoteAccount } from './carrier-quote-client';
import { GhnQuoteClient } from './ghn-quote-client';
import { handoffEvidence } from './quote-handoff';
import { compareQuotes } from './quote-comparison';
import type { QuoteAddressIds } from './quote-address';
import { fanOutQuotes } from './quote-fanout';
import { liveQuoteInput } from './quote-input';

const account: QuoteAccount = {
  id: 'ghn-account',
  merchant_id: 'merchant',
  carrier_code: 'GHN',
  environment: 'sandbox',
};
const address: QuoteAddressIds = {
  origin: { mapping_version: 'legacy', province: '1', district: '1452', ward: '021007' },
  destination: { mapping_version: 'legacy', province: '2', district: '1444', ward: 'A0308' },
};
const request = liveQuoteInput({
  origin: { province_code: 'CN_01', district_code: null, ward_code: 'CN_02' },
  destination: { province_code: 'CN_03', district_code: null, ward_code: 'CN_04' },
  parcel: {
    weight_gram: 600,
    length_cm: 25,
    width_cm: 20,
    height_cm: 8,
    declared_value_vnd: 285000,
  },
  cod_amount_vnd: 130000,
});
const services = [{ service_id: 53320, service_type_id: 2 }];
const token = 'synthetic-ghn-fixture';
const ok = (data: unknown) => Response.json({ code: 200, data });
type Exchange = { path: string; body: Record<string, unknown> };

function fixture(reply: (call: Exchange) => Response) {
  const calls: Exchange[] = [];
  const opens: Array<readonly unknown[]> = [];
  const transport = new GhnClient(
    GHN_STAGING,
    async (...args) => {
      opens.push(args);
      return { token, shopId: '92837' };
    },
    async (url, init) => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, GHN_STAGING);
      const path = parsed.pathname.replace('/shiip/public-api/v2/', '');
      const body = init.body ? JSON.parse(String(init.body)) : {};
      assert.equal(init.method, path === 'shop/all' ? 'GET' : 'POST');
      const call = { path, body };
      calls.push(call);
      return reply(call);
    }
  );
  return { client: dispatchCarrierQuotes('live', transport), transport, opens, calls };
}

async function quote(client: CarrierQuoteClient, { mapped }: { mapped: QuoteAddressIds }) {
  const [result] = await fanOutQuotes(
    client,
    [account],
    request,
    { accountTimeoutMs: 1000, budgetMs: 1000 },
    Date.now(),
    new Map([[account.carrier_code, { ids: mapped }]])
  );
  return result;
}

const twoTier: QuoteAddressIds = {
  origin: { mapping_version: 'v3', province: '1000001', district: null, ward: '1003646' },
  destination: { mapping_version: 'v3', province: '1000002', district: null, ward: '1003430' },
  ghnAddressV2: {
    origin: '72 Đường Mẫu, Phường Sài Gòn, Hồ Chí Minh',
    destination: 'Phường Ba Đình, Hà Nội',
  },
};
const fromNew = {
  is_new_from_address: true,
  from_ward_id_v2: 1003646,
  from_address_v2: twoTier.ghnAddressV2!.origin,
};
const toNew = {
  is_new_to_address: true,
  to_ward_id_v2: 1003430,
  to_address_v2: twoTier.ghnAddressV2!.destination,
};

test('both two-tier and both mixed directions send exactly the per-end fields and skip EDD', async () => {
  for (const [mapped, discovery, feeAddress] of [
    [twoTier, { ...fromNew, ...toNew }, { ...fromNew, ...toNew }],
    [
      { ...twoTier, origin: address.origin },
      { from_district: 1452, ...toNew },
      { from_district_id: 1452, from_ward_code: '021007', ...toNew },
    ],
    [
      { ...twoTier, destination: address.destination },
      { ...fromNew, to_district: 1444 },
      { ...fromNew, to_district_id: 1444, to_ward_code: 'A0308' },
    ],
  ] as const) {
    const f = fixture(({ path }) =>
      path === GHN_QUOTE_PATH.services
        ? ok(services.slice(0, 1))
        : ok({
            total: 70400,
            service_fee: 70000,
            pick_remote_areas_fee: 400,
            insurance_fee: 0,
            cod_fee: 0,
          })
    );
    const result = await quote(f.client, { mapped });
    assert.deepEqual([result.availability, result.reason_code], ['AVAILABLE', null]);
    assert.equal(result.options[0].total_fee_vnd, 70400);
    const evidence = handoffEvidence('GHN', result.options[0].normalized);
    assert.equal(evidence.handoff.pickup.status, 'UNVERIFIED');
    assert.deepEqual(evidence.fees, [
      { code: 'BASE_FREIGHT', amount_vnd: 70000 },
      { code: 'REMOTE_AREA_SURCHARGE', amount_vnd: 400 },
      { code: 'COD_FEE', amount_vnd: 0 },
      { code: 'INSURANCE_FEE', amount_vnd: 0 },
    ]);
    assert.equal(result.options[0].normalized?.sla.estimated_delivery_at, null);
    assert.equal(result.options[0].sla_days, null);
    assert.deepEqual(
      f.calls.map(({ path }) => path),
      [GHN_QUOTE_PATH.services, GHN_QUOTE_PATH.fee]
    );
    assert.deepEqual(f.calls[0].body, { ...discovery, shop_id: 92837 });
    assert.deepEqual(f.calls[1].body, {
      ...feeAddress,
      weight: 600,
      length: 25,
      width: 20,
      height: 8,
      service_type_id: 2,
      insurance_value: 285000,
      cod_value: 130000,
      coupon: null,
    });
    assert.deepEqual(
      f.opens.map(([, , cap]) => cap),
      ['QUOTE', 'QUOTE']
    );
  }
});

test('WARD_IS_INVALID from discovery or fee is an unknown provider result, with no fallback call', async () => {
  for (const failed of [GHN_QUOTE_PATH.services, GHN_QUOTE_PATH.fee]) {
    const f = fixture(({ path }) =>
      path === failed
        ? Response.json(
            {
              code: 400,
              code_message: 'WARD_IS_INVALID',
              message: twoTier.ghnAddressV2!.destination,
            },
            { status: 400 }
          )
        : ok(services.slice(0, 1))
    );
    const result = await quote(f.client, { mapped: twoTier });
    assert.deepEqual(
      [result.availability, result.reason_code],
      ['UNKNOWN_ERROR', 'PROVIDER_ERROR']
    );
    assert.deepEqual(result.options, []);
    assert.equal(f.calls.length, failed === GHN_QUOTE_PATH.services ? 1 : 2);
    assert.ok(!JSON.stringify(result).includes('Ba Đình'));
  }
});

test('GHN quote validation keeps safe refusal text verbatim and suppresses reflected credentials', async () => {
  for (const message of ['Cân nặng không hợp lệ', token, twoTier.ghnAddressV2!.destination]) {
    const f = fixture(() =>
      Response.json({ code: 400, code_message: 'VALIDATION_ERROR', message })
    );
    const response = f.client.quote(account, request, new AbortController().signal, twoTier);
    if (message !== 'Cân nặng không hợp lệ')
      await assert.rejects(response, { message: 'PROVIDER_ERROR' });
    else
      assert.deepEqual(await response, {
        kind: 'UNKNOWN_ERROR',
        reason_code: 'PROVIDER_ERROR',
        refusal_message: message,
      });
  }
});

test('creation preflight forwards the new-address text with the mapped ward ID for each end', async () => {
  for (const explicitPickup of [false, true]) {
    const f = fixture(({ path }) =>
      path === 'shop/all'
        ? ok({ shops: [{ _id: '92837', district_id: explicitPickup ? null : 10 }] })
        : path === GHN_QUOTE_PATH.services
          ? ok(services)
          : ok({ order_code: 'GHN123' })
    );
    const result = await f.transport.call(
      {
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
        carrier_code: account.carrier_code,
        environment: 'sandbox',
      },
      'shipping-order/create',
      { ...toNew, ...(explicitPickup && fromNew), service_type_id: 2 },
      true
    );
    assert.deepEqual(result, { kind: 'OK', data: { order_code: 'GHN123' } });
    assert.deepEqual(f.calls[1], {
      path: GHN_QUOTE_PATH.services,
      body: { shop_id: 92837, ...(explicitPickup ? fromNew : { from_district: 10 }), ...toNew },
    });
  }
});

test('GHN leadtime ranks by Vietnam calendar days, not UTC or elapsed 24-hour periods', async () => {
  const instants = [
    '2026-12-11T17:30:00Z', // Dec 12 00:30 in Vietnam: 1 despite the same UTC date
    '2026-12-11T16:30:00Z', // Dec 11 23:30 in Vietnam: 0
    '2026-12-10T16:30:00Z', // past local day: floor at 0
    '2027-03-01T16:30:00Z', // more than 60 days: cap at 60
    null,
  ];
  const now = () => Date.parse('2026-12-11T00:05:00Z');
  const f = fixture(({ path, body }) => {
    if (path === GHN_QUOTE_PATH.services) {
      return ok(instants.map((_, i) => ({ service_id: i + 1, service_type_id: i + 1 })));
    }
    const i = Number(body.service_type_id) - 1;
    if (path === GHN_QUOTE_PATH.leadtime) {
      const iso = instants[i];
      return ok({ leadtime: iso ? Date.parse(iso) / 1000 : 'not-a-timestamp' });
    }
    const fee = 20_000 + i * 5000;
    return ok({ total: fee, service_fee: fee });
  });
  const result = await quote(new GhnQuoteClient(f.transport, now), { mapped: address });
  assert.equal(result.availability, 'AVAILABLE');
  assert.deepEqual(
    result.options.map((o) => o.sla_days),
    [1, 0, 0, 60, null].map((d) => (d === null ? null : { min_days: d, max_days: d }))
  );
  assert.equal(result.options[1].normalized?.sla.estimated_delivery_at, '2026-12-11T16:30:00.000Z');
  assert.equal(result.options[4].normalized?.sla.estimated_delivery_at, null);

  // Compare the two current options plus the one with no estimate.
  const comparison = compareQuotes(
    [{ ...result, options: [result.options[0], result.options[1], result.options[4]] }],
    Date.now()
  );
  assert.equal(comparison.options.find((o) => o.badges.includes('FASTEST'))?.service_code, 'GHN_2');
  assert.equal(
    comparison.options.find((o) => o.badges.includes('CHEAPEST'))?.service_code,
    'GHN_1'
  );
  assert.equal(comparison.options.find((o) => o.service_code === 'GHN_5')?.balanced_score, null);
});
