import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { GHN_STAGING } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { GHN_QUOTE_PATH, GhnClient } from '../ghn/ghn-client';
import type { OpenCredentials } from '../ghn/ghn-credentials';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_QUOTE_CLIENT,
  type CarrierQuoteClient,
  type QuoteAccount,
} from './carrier-quote-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import type { QuoteAddressIds } from './quote-address';
import { fanOutQuotes } from './quote-fanout';
import type { LiveQuoteRequest } from './quote-input';
import { QuotesModule } from './quotes.module';

const account: QuoteAccount = {
  id: 'ghn-account',
  merchant_id: 'merchant',
  carrier_code: 'GHN',
  environment: 'sandbox',
};
const address: QuoteAddressIds = {
  origin: { mapping_version: 'mapping', province: '1', district: '1452', ward: '021007' },
  destination: { mapping_version: 'mapping', province: '2', district: '1444', ward: 'A0308' },
};
const request: LiveQuoteRequest = {
  origin: { province_code: 'CANON_1', district_code: 'CANON_2', ward_code: 'CANON_3' },
  destination: { province_code: 'CANON_4', district_code: 'CANON_5', ward_code: 'CANON_6' },
  parcel: {
    weight_gram: 600,
    length_cm: 25,
    width_cm: 20,
    height_cm: 8,
    declared_value_vnd: 285000,
  },
  cod_amount_vnd: 130000,
  service_codes: null,
  account_ids: null,
};
const services = [
  { service_id: 53320, service_type_id: 2, short_name: 'Hàng nhẹ' },
  { service_id: 100039, service_type_id: 5, short_name: 'Hàng nặng' },
];
const token = 'synthetic-only-ghn-token';
const shopId = '92837';
const ok = (data: unknown) => Response.json({ code: 200, data });
type Exchange = { path: string; body: Record<string, unknown>; signal: AbortSignal };
function fixture(
  reply: (call: Exchange) => Promise<Response> | Response,
  credentials: OpenCredentials = async () => ({ token, shopId })
) {
  const calls: Exchange[] = [];
  const opens: Parameters<OpenCredentials>[] = [];
  const transport = new GhnClient(
    GHN_STAGING,
    (...args) => {
      opens.push(args);
      return credentials(...args);
    },
    async (url, init) => {
      const parsed = new URL(url);
      assert.equal(parsed.origin, GHN_STAGING);
      assert.equal(init.method, 'POST');
      assert.equal(init.redirect, 'error');
      const headers = new Headers(init.headers);
      assert.equal(headers.get('Token'), token);
      assert.equal(headers.get('ShopId'), shopId);
      assert.ok(init.signal);
      const call = {
        path: parsed.pathname.replace('/shiip/public-api/v2/', ''),
        body: JSON.parse(String(init.body)),
        signal: init.signal,
      };
      calls.push(call);
      return reply(call);
    },
    2000
  );
  return { transport, calls, opens, client: dispatchCarrierQuotes('live', transport) };
}

async function quote(
  client: CarrierQuoteClient,
  { row = account, input = request, mapped = address, timeout = 1000 } = {}
) {
  const [result] = await fanOutQuotes(
    client,
    [row],
    input,
    { accountTimeoutMs: timeout, budgetMs: timeout },
    Date.now(),
    new Map([[row.carrier_code, { ids: mapped }]])
  );
  return result;
}

test('QuotesModule wires live GHN discovery, fees and optional EDD through the configured transport', async () => {
  const f = fixture(({ path, body }) => {
    if (path === GHN_QUOTE_PATH.services) return ok(services);
    if (path === GHN_QUOTE_PATH.leadtime) {
      return ok(body.service_type_id === 2 ? { leadtime: 1_900_000_000 } : {});
    }
    assert.equal(path, GHN_QUOTE_PATH.fee);
    return body.service_type_id === 2
      ? ok({
          total: 22400,
          service_fee: 20000,
          insurance_fee: 500,
          cod_fee: 200,
          pick_station_fee: 300,
          pick_remote_areas_fee: 400,
          deliver_remote_areas_fee: 500,
          r2s_fee: 100,
          return_again: 400,
          coupon_value: 0,
        })
      : ok({ total: 35000, service_fee: 35000 });
  });
  const module = await Test.createTestingModule({ imports: [QuotesModule] })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live' })
    .overrideProvider(GhnClient)
    .useValue(f.transport)
    .compile();
  try {
    const result = await quote(module.get<CarrierQuoteClient>(CARRIER_QUOTE_CLIENT));
    assert.equal(result.availability, 'AVAILABLE');
    assert.equal(result.reason_code, null);
    assert.deepEqual(
      result.options.map((o) => [o.service_code, o.total_fee_vnd]),
      [
        ['GHN_53320', 22400],
        ['GHN_100039', 35000],
      ]
    );
    const [light, heavy] = result.options.map((o) => o.normalized!);
    assert.deepEqual(light.vat, { state: 'UNKNOWN', amount_vnd: null });
    assert.equal(light.subtotal_excl_vat_vnd, null);
    assert.equal(light.sla.estimated_delivery_at, new Date(1_900_000_000_000).toISOString());
    assert.equal(heavy.sla.estimated_delivery_at, null);
    assert.equal(heavy.sla.min_days, null);
    assert.deepEqual(
      light.components.map((c) => [c.code, c.amount_vnd]),
      [
        ['BASE_FREIGHT', 20000],
        ['SURCHARGE', 400],
        ['REMOTE_AREA_SURCHARGE', 900],
        ['COD_FEE', 200],
        ['INSURANCE_FEE', 500],
        ['RETURN_FEE', 400],
      ]
    );
    assert.deepEqual(f.calls[0].body, { from_district: 1452, to_district: 1444, shop_id: 92837 });
    assert.deepEqual(f.calls.find((c) => c.path === GHN_QUOTE_PATH.fee)?.body, {
      from_district_id: 1452,
      from_ward_code: '021007',
      to_district_id: 1444,
      to_ward_code: 'A0308',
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
      ['QUOTE', 'QUOTE', 'QUOTE', 'EDD', 'EDD']
    );
    for (const [target, mutation] of f.opens) {
      assert.deepEqual(target, {
        merchant_id: account.merchant_id,
        carrier_account_id: account.id,
        carrier_code: 'GHN',
        environment: 'sandbox',
      });
      assert.equal(mutation, false);
    }
  } finally {
    await module.close();
  }
});

test('filters by the returned service code before fee/EDD calls and leaves optional dimensions unset', async () => {
  const f = fixture(({ path }) =>
    path === GHN_QUOTE_PATH.services ? ok(services) : ok({ total: 35000, service_fee: 35000 })
  );
  const result = await quote(f.client, {
    input: {
      ...request,
      service_codes: ['GHN_100039'],
      parcel: { ...request.parcel, length_cm: null, width_cm: null, height_cm: null },
    },
  });
  assert.equal(result.options[0].service_code, 'GHN_100039');
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[1].body.service_type_id, 5);
  assert.ok(!Object.hasOwn(f.calls[1].body, 'length'));
});

test('HTTP 401 and GHN shop ownership refusal both require account action without leaking details', async () => {
  for (const reply of [
    () => Response.json({ message: token }, { status: 401 }),
    () => Response.json({ code: 400, code_message: 'CLIENT_NOT_BELONG_OF_SHOP' }, { status: 400 }),
  ]) {
    const f = fixture(reply);
    const result = await quote(f.client);
    assert.equal(result.availability, 'ACCOUNT_ACTION_REQUIRED');
    assert.equal(result.reason_code, 'CARRIER_AUTH_REQUIRED');
    assert.deepEqual(result.options, []);
    assert.ok(!JSON.stringify(result).includes(token));
    assert.equal(f.calls.length, 1);
  }
});

test('a fee request gets aborted at the fan-out deadline; no retries, EDD or fallback price', async () => {
  const f = fixture(({ path, signal }) => {
    if (path === GHN_QUOTE_PATH.services) return ok(services.slice(0, 1));
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new Error(token)), { once: true });
    });
  });
  const result = await quote(f.client, { timeout: 50 });
  assert.equal(result.availability, 'UNKNOWN_ERROR');
  assert.equal(result.reason_code, 'TIMEOUT');
  assert.deepEqual(result.options, []);
  assert.deepEqual(
    f.calls.map(({ path }) => path),
    [GHN_QUOTE_PATH.services, GHN_QUOTE_PATH.fee]
  );
  assert.ok(f.calls[1].signal.aborted);
});

test('temporary transport failures stay unknown; only an empty discovered route is unsupported', async () => {
  for (const [reply, availability, reason] of [
    [() => ok([]), 'UNSUPPORTED', 'ROUTE_NOT_SERVED'],
    [() => Response.json({ message: token }, { status: 503 }), 'UNKNOWN_ERROR', 'PROVIDER_ERROR'],
    [() => ok({}), 'UNKNOWN_ERROR', 'INVALID_RESPONSE'],
  ] as const) {
    const f = fixture(reply);
    const result = await quote(f.client);
    assert.equal(result.availability, availability);
    assert.equal(result.reason_code, reason);
    assert.deepEqual(result.options, []);
    assert.equal(f.calls.length, 1);
  }
});

test('fractional or unreconciled fees and unrepresentable discounts never enter routing', async () => {
  for (const fee of [
    { total: 10000.5, service_fee: 10000 },
    { total: 11000, service_fee: 10000, unrecognized_fee: 1000 },
    { total: 9000, service_fee: 10000, coupon_value: 1000 },
  ]) {
    const f = fixture(({ path }) =>
      path === GHN_QUOTE_PATH.services ? ok(services.slice(0, 1)) : ok(fee)
    );
    const result = await quote(f.client);
    assert.equal(result.reason_code, 'INVALID_RESPONSE');
    assert.deepEqual(result.options, []);
    assert.equal(f.calls.length, 2);
  }
});

test('mode, carrier, environment, mapping and capability gates never send an unauthorized quote', async () => {
  const f = fixture(
    () => ok(services),
    async () => ({
      kind: 'NOT_SENT',
      failure_code: 'CARRIER_UNSUPPORTED',
    })
  );
  for (const mode of ['mock', 'disabled'] as const) {
    const result = await quote(dispatchCarrierQuotes(mode, f.transport));
    assert.equal(result.reason_code, 'ADAPTER_UNAVAILABLE');
  }
  assert.equal(
    (await quote(f.client, { row: { ...account, carrier_code: 'GHTK' } })).reason_code,
    'ADAPTER_UNAVAILABLE'
  );
  assert.equal(
    (await quote(f.client, { row: { ...account, environment: 'production' } })).reason_code,
    'CARRIER_UNSUPPORTED'
  );
  assert.equal(
    (
      await quote(f.client, {
        mapped: { ...address, origin: { ...address.origin, district: null } },
      })
    ).reason_code,
    'ADDRESS_FORMAT_UNSUPPORTED'
  );
  assert.equal(f.opens.length, 0);
  assert.equal((await quote(f.client)).reason_code, 'CARRIER_UNSUPPORTED');
  assert.equal(f.calls.length, 0);
  assert.equal(f.opens[0][2], 'QUOTE');
});

test('EDD capability refusal keeps the real fee, without sending a leadtime request', async () => {
  const f = fixture(
    ({ path }) =>
      path === GHN_QUOTE_PATH.services
        ? ok(services.slice(0, 1))
        : ok({ total: 20900, service_fee: 20900 }),
    async (_target, _mutation, cap) =>
      cap === 'EDD' ? { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' } : { token, shopId }
  );
  const result = await quote(f.client);
  assert.equal(result.availability, 'AVAILABLE');
  assert.equal(result.options[0].total_fee_vnd, 20900);
  assert.equal(result.options[0].normalized?.sla.estimated_delivery_at, null);
  assert.equal(f.calls.length, 2);
});

test('a slow optional EDD is canceled without discarding a completed fee', async () => {
  const f = fixture(({ path }) => {
    if (path === GHN_QUOTE_PATH.services) return ok(services.slice(0, 1));
    if (path === GHN_QUOTE_PATH.fee) return ok({ total: 20900, service_fee: 20900 });
    // Simulates a blocked credential read or transport that hasn't observed the abort yet.
    return new Promise(() => undefined);
  });
  const result = await quote(f.client, { timeout: 1500 });
  assert.equal(result.availability, 'AVAILABLE');
  assert.equal(result.options[0].total_fee_vnd, 20900);
  assert.equal(result.options[0].normalized?.sla.estimated_delivery_at, null);
  assert.ok(f.calls.find((c) => c.path === GHN_QUOTE_PATH.leadtime)?.signal.aborted);
});
