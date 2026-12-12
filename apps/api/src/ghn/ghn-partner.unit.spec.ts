import { randomBytes, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { GHN_STAGING } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { accountCredentials } from './ghn-credentials';
import { GhnClient } from './ghn-client';
import { partnerRef } from './ghn-partner';

test('quote, station and create use the current platform token and the linked customer ShopId', async () => {
  const shopId = '21',
    identity = '17',
    versionId = randomUUID(),
    token = randomUUID();
  const target = {
    merchant_id: randomUUID(),
    carrier_account_id: randomUUID(),
    carrier_code: 'GHN',
    environment: 'sandbox',
  };
  let current = { token, shopId: identity };
  const settings = { ghnPartner: async (env: string) => (env === 'sandbox' ? current : null) };
  const tx = {
    carrierAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, target.merchant_id);
        assert.equal(where.id, target.carrier_account_id);
        assert.equal(where.status, 'ACTIVE');
        return {
          credential_mode: 'PLATFORM_PARTNER',
          external_account_ref: shopId,
          encrypted_credentials: versionId,
        };
      },
    },
    carrierCredentialVersion: {
      findFirst: async () => ({ id: versionId, ciphertext: partnerRef('sandbox', identity) }),
    },
  };
  const open = accountCredentials(
    { $transaction: (fn: (db: typeof tx) => unknown) => fn(tx) } as never,
    new CarrierVault(randomBytes(32)),
    { check: async () => ({ allowed: true, outcome: 'SUPPORTED' }) },
    'GHN',
    settings
  );
  const paths: string[] = [];
  const client = new GhnClient(GHN_STAGING, open, async (url, init) => {
    const path = new URL(url).pathname.split('/v2/')[1];
    paths.push(path);
    assert.equal(new Headers(init.headers).get('Token'), current.token);
    if (path === 'shop/all')
      return Response.json({ code: 200, data: { shops: [{ _id: shopId, district_id: 1 }] } });
    assert.equal(new Headers(init.headers).get('ShopId'), shopId);
    if (path.endsWith('available-services')) {
      assert.equal(JSON.parse(String(init.body)).shop_id, Number(shopId));
      return Response.json({ code: 200, data: [{ service_type_id: 2, service_id: 3 }] });
    }
    return Response.json({ code: 200, data: {} });
  });
  for (const [path, body, mutate] of [
    ['shipping-order/fee', {}, false],
    ['station/get', undefined, false],
    ['shipping-order/create', { service_type_id: 2, to_district_id: 2 }, true],
  ] as const)
    assert.equal((await client.call(target, path, body, mutate)).kind, 'OK');
  assert.deepEqual(paths, [
    'shipping-order/fee',
    'station/get',
    'shop/all',
    'shipping-order/available-services',
    'shipping-order/create',
  ]);
  current = { token: randomUUID(), shopId: identity };
  assert.equal((await client.call(target, 'station/get')).kind, 'OK');
  current = { token, shopId: '18' };
  assert.equal((await client.call(target, 'station/get')).kind, 'NOT_SENT');
});
