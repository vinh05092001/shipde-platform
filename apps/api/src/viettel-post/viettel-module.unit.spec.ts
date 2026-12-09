import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { createLocalTestDatabase } from '@shipde/testkit';
import { ConnectQueueConsumer } from '../carrier-accounts/connect-consumer';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { accountCredentials } from '../ghn/ghn-credentials';
import { ViettelPostClient } from './viettel-client';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { GhnModule } from '../ghn/ghn.module';
import { CARRIER_CREATE_GATEWAY } from '../shipment-create/carrier-create-gateway';
import { CARRIER_CANCEL_GATEWAY } from '../shipment-cancel/cancel-gateway';
import { CARRIER_LABEL_GATEWAY } from '../labels/label-carrier-gateway';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';

for (const mode of ['live', 'disabled', 'mock']) {
  test(`Viettel Post shipment ports and account probe in ${mode} mode`, async () => {
    const app = await Test.createTestingModule({ imports: [GhnModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({ CARRIER_MODE: mode })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    try {
      for (const [token, method] of [
        [CARRIER_CREATE_GATEWAY, 'supportsCreate'],
        [CARRIER_CANCEL_GATEWAY, 'supportsCancel'],
        [CARRIER_LABEL_GATEWAY, 'supportsLabel'],
      ] as const) {
        const port = app.get(token);
        assert.equal(port[method]('VIETTEL_POST'), mode === 'live');
        assert.equal(port[method]('GHN'), mode === 'live');
        assert.equal(port[method]('JT'), false);
      }
      assert.equal(app.get(CARRIER_PROBE).canProbe('sandbox', 'VIETTEL_POST'), mode === 'live');
      assert.equal(app.get(CARRIER_PROBE).canProbe('production', 'VIETTEL_POST'), false);
    } finally {
      await app.close();
    }
  });
}

test('a queued inventory probe activates its own account and the live port uses that vault credential', async () => {
  const local = await createLocalTestDatabase(PrismaService, { TEST_DB: 'local' });
  const db = local.prisma;
  const vault = new CarrierVault(randomBytes(32));
  const registry = new CapabilityRegistry(db);
  const merchant_id = randomUUID(),
    account_id = randomUUID(),
    version_id = randomUUID(),
    secret = randomUUID();
  const requests: string[] = [];
  const client = new ViettelPostClient(
    undefined,
    accountCredentials(db, vault, registry, 'VIETTEL_POST'),
    async (url, init) => {
      assert.equal(new Headers(init.headers).get('Token'), secret);
      const path = new URL(url).pathname;
      requests.push(path);
      return Response.json({
        status: 200,
        error: false,
        data: path.endsWith('/listInventory') ? [{ groupaddressId: 21 }] : true,
      });
    }
  );
  const app = await Test.createTestingModule({ imports: [GhnModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live' })
    .overrideProvider(PrismaService)
    .useValue(db)
    .overrideProvider(ViettelPostClient)
    .useValue(client)
    .compile();
  try {
    await db.merchant.create({
      data: { id: merchant_id, code: merchant_id, name: 'Connector test' },
    });
    await db.carrierAccount.create({
      data: {
        id: account_id,
        merchant_id,
        carrier_code: 'VIETTEL_POST',
        label: 'Test shop',
        encrypted_credentials: version_id,
        environment: 'sandbox',
        external_account_ref: '21',
        permission_profile: 'ACTION',
        status: 'TESTING',
      },
    });
    await db.carrierCredentialVersion.create({
      data: {
        id: version_id,
        merchant_id,
        account_id,
        version: 1,
        ciphertext: vault.seal({ merchant_id, account_id, version_id }, secret),
      },
    });
    await db.carrierTestRequest.create({
      data: {
        merchant_id,
        account_id,
        version: 1,
        key_hash: randomBytes(32).toString('hex'),
        fingerprint: randomBytes(32).toString('hex'),
      },
    });
    const consumer = new ConnectQueueConsumer(db, vault, app.get(CARRIER_PROBE), registry);
    assert.deepEqual(await consumer.run({ merchantId: merchant_id }), {
      claimed: 1,
      recorded: 1,
      lost: 0,
      failed: 0,
    });
    const account = await db.carrierAccount.findFirstOrThrow({
      where: { merchant_id, id: account_id },
    });
    assert.equal(account.status, 'ACTIVE');
    const cancel = app.get(CARRIER_CANCEL_GATEWAY);
    const request = {
      merchant_id,
      carrier_account_id: account_id,
      environment: 'sandbox',
      carrier_code: 'VIETTEL_POST',
      tracking_code: 'VTP123',
      client_reference: 'TEST',
    };
    const signal = new AbortController().signal;
    assert.equal(
      (await cancel.cancel({ ...request, merchant_id: randomUUID() }, signal)).kind,
      'NOT_SENT'
    );
    assert.equal((await cancel.cancel(request, signal)).kind, 'SUCCEEDED');
    assert.deepEqual(requests, ['/v2/user/listInventory', '/v2/order/UpdateOrder']);
  } finally {
    await app.close();
    await local.close();
  }
});
