import assert from 'node:assert/strict';
import { test } from 'node:test';
import { JT_SANDBOX, JT_PRODUCTION, jtOrigin } from '@shipde/config';
import { classify } from '../carrier-accounts/carrier-probe';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { NoTrackingSource } from '../tracking-poll/tracking-source';
import { JtClient } from './jt-client';
import { openJtShop, parseJtShop } from './jt-credentials';
import { JtGateways } from './jt-gateways';
import { withJtTracking } from './jt-trace';
import { fixture, ok, platform, r, shop, signal } from './jt-test-fixture';

test('trace feeds the poller and confirms cancellation only from the latest matching scan', async () => {
  const details = [
    { scanTypeCode: 105, scanTime: '2026-12-09 11:00:00' },
    { scanTypeCode: 103, scanTime: '2026-12-09 10:00:00' },
  ];
  const f = fixture(() => ok([{ billCode: 'JT42', details }]));
  const source = withJtTracking(new NoTrackingSource(), f.client, true);
  assert.deepEqual(source.carriers, ['JT']);
  assert.deepEqual(await source.track(r, signal), {
    kind: 'EVENTS',
    events: [
      { raw_status: '105', occurred_at: new Date('2026-12-09T04:00:00Z') },
      { raw_status: '103', occurred_at: new Date('2026-12-09T03:00:00Z') },
    ],
  });
  assert.deepEqual(await f.gateway.cancelState(r, signal), { kind: 'CANCELLED' });
  assert.ok(
    f.calls.every((call) => call.url.endsWith('/logistics/trace') && call.body.billCodes === 'JT42')
  );
  details.push({ scanTypeCode: 106, scanTime: '2026-12-09 11:00:00' });
  assert.deepEqual(await f.gateway.cancelState(r, signal), { kind: 'UNKNOWN' });
  const mismatch = fixture(() => ok([{ billCode: 'OTHER', details }]));
  assert.deepEqual(await mismatch.gateway.cancelState(r, signal), { kind: 'UNKNOWN' });
});

test('connection test uses a signed fee read for the stored customer and requires an actual fee', async () => {
  const f = fixture(() => ok({ price: 12345, codFee: 0, insuranceFee: 0 }));
  const input = { shopId: shop.customerCode, token: JSON.stringify(shop), environment: 'sandbox' };
  const result = classify(await f.client.probe(input, signal), shop.customerCode);
  assert.equal(result.status, 'SUCCEEDED');
  assert.deepEqual(result.capabilities, ['AUTHENTICATE', 'SHOP_ACCESS']);
  assert.equal(f.calls[0].url, JT_SANDBOX + '/webopenplatformapi/api/spmComCost/getComCost');
  assert.equal(f.calls[0].body.customerCode, shop.customerCode);
  assert.ok(f.calls[0].headers.get('digest'));
  assert.deepEqual(await f.client.probe({ ...input, shopId: 'OTHER' }, signal), {
    kind: 'INVALID_RESPONSE',
  });
  assert.equal(f.calls.length, 1);
  assert.deepEqual(await fixture(() => ok({})).client.probe(input, signal), {
    kind: 'INVALID_RESPONSE',
  });
});

test('missing platform keys or a mismatched environment prevent both vault access and HTTP', async () => {
  let opened = 0,
    sent = 0;
  for (const config of [{ JT_API_ACCOUNT: 'only-account' }, { JT_PRIVATE_KEY: 'only-key' }]) {
    const client = new JtClient(
      config,
      async () => {
        opened++;
        return shop;
      },
      async () => {
        sent++;
        return ok({});
      }
    );
    const result = await new JtGateways(client).create(r);
    assert.equal(result.kind, 'NOT_SENT');
    assert.match(JSON.stringify(result), /not configured/);
    assert.deepEqual(withJtTracking(new NoTrackingSource(), client, true).carriers, []);
  }
  const client = new JtClient(
    { ...platform, JT_API_BASE_URL: JT_PRODUCTION },
    async () => {
      opened++;
      return shop;
    },
    async () => {
      sent++;
      return ok({});
    }
  );
  assert.equal((await new JtGateways(client).create(r)).kind, 'NOT_SENT');
  assert.equal(opened, 0);
  assert.equal(sent, 0);
  assert.equal(jtOrigin('https://untrusted.invalid'), null);
  assert.equal(parseJtShop('legacy token'), null);
});

test('opens the active tenant account and its current credential and gates tracking reads', async () => {
  const vault = new CarrierVault(Buffer.alloc(32, 7));
  const address = {
    merchant_id: r.merchant_id,
    account_id: r.carrier_account_id,
    version_id: 'version',
  };
  const ciphertext = vault.seal(address, JSON.stringify(shop));
  const tx = {
    carrierAccount: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, r.merchant_id);
        assert.equal(where.id, r.carrier_account_id);
        assert.equal(where.environment, 'sandbox');
        assert.equal(where.carrier_code, 'JT');
        assert.equal(where.status, 'ACTIVE');
        assert.equal(where.permission_profile, 'ACTION');
        return {
          external_account_ref: shop.customerCode,
          encrypted_credentials: address.version_id,
        };
      },
    },
    carrierCredentialVersion: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, r.merchant_id);
        assert.equal(where.account_id, r.carrier_account_id);
        assert.equal(where.status, 'CURRENT');
        assert.equal(where.id, address.version_id);
        assert.ok(Array.isArray(where.OR));
        return { id: address.version_id, ciphertext };
      },
    },
  };
  const registry = {
    check: async (_: unknown, target: unknown) => {
      assert.deepEqual(target, {
        merchant_id: r.merchant_id,
        account_id: r.carrier_account_id,
        capability: 'TRACKING_POLL',
      });
      return { allowed: false, outcome: 'UNSUPPORTED' };
    },
  };
  const open = openJtShop(
    { $transaction: (work: (t: typeof tx) => unknown) => work(tx) } as never,
    vault,
    registry as never
  );
  assert.deepEqual(await open(r, true), shop);
  assert.equal(await open(r, true, true), 'UNSUPPORTED');
});
