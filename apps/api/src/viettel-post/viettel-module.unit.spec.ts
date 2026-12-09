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
import { GhnClient } from '../ghn/ghn-client';
import { CARRIER_LABEL_DOCUMENT_ACTIVE, GhnModule, carrierLabelGateway } from '../ghn/ghn.module';
import { JtClient } from '../jt/jt-client';
import { CARRIER_CREATE_GATEWAY } from '../shipment-create/carrier-create-gateway';
import { CARRIER_CANCEL_GATEWAY } from '../shipment-cancel/cancel-gateway';
import {
  CARRIER_LABEL_GATEWAY,
  type CarrierLabelRequest,
  UnconfirmedLabelGateway,
} from '../labels/label-carrier-gateway';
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
      ] as const) {
        const port = app.get(token);
        assert.equal(port[method]('VIETTEL_POST'), mode === 'live');
        assert.equal(port[method]('GHN'), mode === 'live');
        assert.equal(port[method]('JT'), false);
      }
      // D9: the live label document stays behind the shared switch, which is off.
      assert.equal(CARRIER_LABEL_DOCUMENT_ACTIVE, false);
      assert.ok(app.get(CARRIER_LABEL_GATEWAY) instanceof UnconfirmedLabelGateway);
      // D10: the create eligibility check reads the Viettel Post connector's own environment.
      const create = app.get(CARRIER_CREATE_GATEWAY);
      assert.equal(
        create.environmentFor?.('VIETTEL_POST'),
        mode === 'live' ? 'sandbox' : undefined
      );
      assert.equal(create.configurationIssue?.('VIETTEL_POST'), undefined);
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
        data: path.endsWith('/listInventory') ? [{ groupaddressId: 21 }] : null,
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

test('D9: with the label switch on, the label port dispatches Viettel Post to its own client', async () => {
  const labels: string[] = [];
  const vtp = {
    label: async (r: CarrierLabelRequest) => {
      labels.push(r.tracking_code);
      return { kind: 'NOT_SENT' };
    },
  } as unknown as ViettelPostClient;
  const ghn = {} as GhnClient;
  const jt = { configured: false } as JtClient;
  const request = {
    merchant_id: randomUUID(),
    carrier_account_id: randomUUID(),
    carrier_code: 'VIETTEL_POST',
    environment: 'sandbox',
    tracking_code: 'VTP123',
  } as CarrierLabelRequest;
  const signal = new AbortController().signal;
  const off = carrierLabelGateway(ghn, jt, false, { vtp });
  assert.ok(off instanceof UnconfirmedLabelGateway);
  const on = carrierLabelGateway(ghn, jt, true, { vtp });
  assert.equal(on.supportsLabel('VIETTEL_POST'), true);
  await on.getLabel(request, signal);
  assert.deepEqual(labels, ['VTP123']);
  const without = carrierLabelGateway(ghn, jt, true);
  assert.equal(without.supportsLabel('VIETTEL_POST'), false);
  assert.deepEqual(await without.getLabel(request, signal), { kind: 'NOT_SENT' });
  assert.deepEqual(labels, ['VTP123']);
});
