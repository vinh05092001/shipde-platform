import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GHN_STAGING } from '@shipde/config';
import { GhnClient } from './ghn-client';
import { GhnCreateGateway } from './ghn-gateways';

function createWith(service_code: string) {
  const creates: Record<string, unknown>[] = [];
  const client = new GhnClient(
    GHN_STAGING,
    async () => ({ token: randomUUID(), shopId: '12' }),
    async (url, init) => {
      let data;
      if (url.includes('/shop/all')) data = { shops: [{ _id: '12', district_id: 10 }] };
      else if (url.endsWith('/available-services'))
        data = [22, 23].map((service_id) => ({ service_id, service_type_id: 2 }));
      else {
        assert.ok(url.endsWith('/shipping-order/create'));
        creates.push(JSON.parse(String(init.body)));
        data = { order_code: 'TEST123' };
      }
      return Response.json({ code: 200, data });
    }
  );
  const result = new GhnCreateGateway(client).create({
    merchant_id: randomUUID(),
    carrier_account_id: randomUUID(),
    carrier_code: 'GHN',
    service_code,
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
    recipient_address: { mapping_version: 'v1', province: '1', district: '2', ward: '003' },
    recipient: {
      recipient_name: 'Test',
      recipient_address: 'Test street',
      recipient_phone: '000',
      recipient_ward: 'Ward',
      recipient_province: 'Province',
      items: [],
    },
  });
  return { creates, result };
}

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
