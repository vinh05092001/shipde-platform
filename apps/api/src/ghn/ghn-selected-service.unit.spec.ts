import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GHN_STAGING } from '@shipde/config';
import { SHOP_PAGE_SIZE } from '../carrier-accounts/carrier-probe';
import { GhnClient } from './ghn-client';
import { GhnCreateGateway } from './ghn-gateways';
import { quotedRoute } from './ghn-quoted-pickup';
import type { CarrierCreateRequest } from '../shipment-create/carrier-create-gateway';

const recipient = { mapping_version: 'v1', province: '1', district: '2', ward: '003' };
const destination = { to_district_id: 2, to_ward_code: '003' };

function createWith(
  service_code: string,
  quote?: CarrierCreateRequest['selected_quote'],
  probe: 'normal' | 'expire' | 'expire-before-next-page' = 'normal'
) {
  const creates: Record<string, unknown>[] = [];
  const services: Record<string, unknown>[] = [];
  const calls: string[] = [];
  let now = 100;
  const client = new GhnClient(
    GHN_STAGING,
    async () => ({ token: randomUUID(), shopId: '12' }),
    async (url, init) => {
      let data;
      if (url.includes('/shop/all')) {
        calls.push('shop');
        if (probe !== 'normal') now = 200;
        const shops =
          probe === 'expire-before-next-page'
            ? Array.from({ length: SHOP_PAGE_SIZE }, (_, i) => ({ _id: String(1000 + i) }))
            : [{ _id: '12', district_id: 10 }];
        data = { shops };
      } else if (url.endsWith('/available-services')) {
        calls.push('services');
        services.push(JSON.parse(String(init.body)));
        now = 200;
        data = [22, 23].map((service_id) => ({ service_id, service_type_id: 2 }));
      } else {
        assert.ok(url.endsWith('/shipping-order/create'));
        creates.push(JSON.parse(String(init.body)));
        data = { order_code: 'TEST123' };
      }
      return Response.json({ code: 200, data });
    },
    undefined,
    () => now
  );
  const result = new GhnCreateGateway(client).create({
    merchant_id: randomUUID(),
    carrier_account_id: randomUUID(),
    carrier_code: 'GHN',
    service_code,
    selected_quote: quote,
    environment: 'sandbox',
    client_reference: 'TEST1',
    weight_gram: 500,
    length_cm: null,
    width_cm: null,
    height_cm: null,
    declared_value_vnd: 0,
    cod_vnd: 0,
    fee_payer: 'SHOP',
    note: null,
    recipient_address: recipient,
    recipient: {
      recipient_name: 'Test',
      recipient_address: 'Test street',
      recipient_phone: '000',
      recipient_ward: 'Ward',
      recipient_province: 'Province',
      items: [],
    },
  });
  return { creates, services, calls, result };
}

const names = {
  from_address: 'Fixture street',
  from_ward_name: 'Fixture ward',
  from_district_name: 'Fixture district',
  from_province_name: 'Fixture province',
};
const origin = { from_district_id: 11, from_ward_code: '007' };
const quote = { expires_at_ms: 201, route: { ...origin, ...names } };

test('availability and create use the quoted warehouse when both districts offer the service', async () => {
  const { creates, services, result } = createWith('GHN_23', quote);
  assert.equal((await result).kind, 'SUCCEEDED');
  assert.equal(services[0].from_district, 11);
  for (const [key, value] of Object.entries(quote.route)) assert.equal(creates[0][key], value);
});

test('two-tier availability and create carry the captured ward and full pickup address', async () => {
  const { from_address, from_ward_name, from_province_name } = names;
  const fee = {
    is_new_from_address: true,
    from_ward_id_v2: 42,
    from_address_v2: [from_address, from_ward_name, from_province_name].join(', '),
  };
  const address = { from_address, from_ward_name, from_province_name };
  const route = quotedRoute(JSON.stringify({ ...fee, ...destination }), address, recipient);
  const { creates, services, result } = createWith('GHN_23', { ...quote, route });
  assert.equal((await result).kind, 'SUCCEEDED');
  for (const [key, value] of Object.entries(fee)) {
    assert.equal(services[0][key], value);
    assert.equal(creates[0][key], value);
  }
  for (const [key, value] of Object.entries(address)) assert.equal(creates[0][key], value);
});

test('missing pickup evidence or a fee/address mismatch refuses before checking services', async () => {
  for (const route of [
    quotedRoute(JSON.stringify({ ...origin, ...destination }), null, recipient),
    quotedRoute(JSON.stringify({ from_district_id: 11, ...destination }), names, recipient),
    quotedRoute(JSON.stringify({ ...origin, ...destination }), names, {
      ...recipient,
      ward: '004',
    }),
    quotedRoute(
      JSON.stringify({
        is_new_from_address: true,
        from_ward_id_v2: 42,
        from_address_v2: 'Different ward',
        ...destination,
      }),
      { ...names, from_district_name: undefined },
      recipient
    ),
  ]) {
    const { creates, services, result } = createWith('GHN_23', { ...quote, route });
    assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'QUOTE_ROUTE_UNSUPPORTED' });
    assert.equal(services.length, 0);
    assert.equal(creates.length, 0);
  }
});

test('expiry at the end of availability refuses the carrier mutation', async () => {
  const { creates, services, result } = createWith('GHN_23', { ...quote, expires_at_ms: 200 });
  assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' });
  assert.equal(services.length, 1);
  assert.equal(creates.length, 0);
});

test('expiry during the shop probe prevents an availability request', async () => {
  const { calls, creates, result } = createWith(
    'GHN_23',
    { ...quote, expires_at_ms: 200 },
    'expire'
  );
  assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' });
  assert.deepEqual(calls, ['shop']);
  assert.equal(creates.length, 0);
});

test('expiry during a shop page prevents another page request', async () => {
  const { calls, result } = createWith(
    'GHN_23',
    { ...quote, expires_at_ms: 200 },
    'expire-before-next-page'
  );
  assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' });
  assert.deepEqual(calls, ['shop']);
});

test('an expired quote with missing pickup evidence reports expiry before route refusal', async () => {
  const { calls, creates, result } = createWith('GHN_23', { route: null, expires_at_ms: 100 });
  assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'QUOTE_EXPIRED' });
  assert.deepEqual(calls, []);
  assert.equal(creates.length, 0);
});

test('books the selected GHN service even when the first service has the same type', async () => {
  const { creates, result } = createWith('GHN_23');
  assert.equal((await result).kind, 'SUCCEEDED');
  assert.deepEqual(
    creates.map((body) => body.service_id),
    [23]
  );
});

test('a missing or malformed selected service never books a substitute', async () => {
  for (const code of ['GHN_24', 'GHN_022', 'STANDARD']) {
    const { creates, result } = createWith(code);
    assert.deepEqual(await result, { kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' });
    assert.equal(creates.length, 0);
  }
});
