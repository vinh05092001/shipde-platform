import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { GHN_PRODUCTION } from '@shipde/config';
import { accountOutcome } from '../carrier-switch/carrier-switch-plan';
import { createRefusal } from '../shipment-create/shipment-create-account';
import { normalizeLookup } from '../shipment-create/carrier-create-gateway';
import { reconcileStep } from '../shipment-create/shipment-create-policy';
import { APP_CONFIG } from '../config.token';
import { GhnModule } from '../ghn/ghn.module';
import { PrismaService } from '../prisma/prisma.service';
import { CARRIER_CREATE_GATEWAY } from '../shipment-create/carrier-create-gateway';
import { CARRIER_CANCEL_GATEWAY } from '../shipment-cancel/cancel-gateway';
import {
  CARRIER_LABEL_GATEWAY,
  UnconfirmedLabelGateway,
  type CarrierLabelGateway,
} from '../labels/label-carrier-gateway';
import { CARRIER_UPDATE_GATEWAY } from '../shipment-update/carrier-update-gateway';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';
import type { GhnClient } from '../ghn/ghn-client';
import { CARRIER_LABEL_DOCUMENT_ACTIVE, carrierLabelGateway } from '../ghn/ghn.module';
import { fixture, SHIPMENT } from '../labels/label.unit-support';
import { JtClient } from './jt-client';

test('D10: J&T cannot look up a create by reference and hands the command to manual reconciliation', async () => {
  const jt = printingJt();
  const module = await Test.createTestingModule({ imports: [GhnModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live' })
    .overrideProvider(PrismaService)
    .useValue({})
    .overrideProvider(JtClient)
    .useValue(jt.client)
    .compile();
  try {
    const gateway = module.get(CARRIER_CREATE_GATEWAY);
    assert.equal(gateway.supportsLookup('JT'), false);
    const lookup = normalizeLookup(
      await gateway.lookup({ carrier_code: 'JT', client_reference: 'SD42' })
    );
    assert.equal(lookup.kind, 'UNSUPPORTED');
    assert.equal(reconcileStep(lookup, 1, new Date(), Date.now()).step, 'MANUAL');
    assert.equal(jt.paths.length, 0);
  } finally {
    await module.close();
  }
});

test('D11: create eligibility uses the configured environment of the selected live carrier', async () => {
  const module = await Test.createTestingModule({ imports: [GhnModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({
      CARRIER_MODE: 'live',
      GHN_API_BASE_URL: GHN_PRODUCTION,
      JT_API_ACCOUNT: 'fixture',
      JT_PRIVATE_KEY: 'fixture',
    })
    .overrideProvider(PrismaService)
    .useValue({ platformSetting: { findUnique: async () => null } })
    .compile();
  try {
    const gateway = module.get(CARRIER_CREATE_GATEWAY);
    for (const [carrier_code, environment, expected] of [
      ['JT', 'production', 'ENVIRONMENT_MISMATCH'],
      ['GHN', 'sandbox', 'ENVIRONMENT_MISMATCH'],
      ['JT', 'sandbox', null],
      ['GHN', 'production', null],
    ] as const) {
      const registry = {
        check: async () => {
          assert.equal(expected, null);
          return { allowed: true };
        },
      };
      const account = {
        carrier_code,
        environment,
        id: 'a',
        status: 'ACTIVE',
        permission_profile: 'ACTION',
        warehouse_id: null,
      };
      const refusal = await createRefusal({} as never, registry as never, gateway, 'm', account);
      assert.equal(refusal, expected);
      assert.equal(accountOutcome(true, refusal), expected ? 'ACCOUNT_NOT_USABLE' : 'READY');
    }
  } finally {
    await module.close();
  }
});

test('J&T polls other instances’ changes and only a missing row permits env fallback', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let row: { ciphertext: string | null } | null = { ciphertext: null };
  const module = await Test.createTestingModule({ imports: [GhnModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live', JT_API_ACCOUNT: 'fixture', JT_PRIVATE_KEY: 'fixture' })
    .overrideProvider(PrismaService)
    .useValue({ platformSetting: { findUnique: async () => row } })
    .compile();
  const poll = async () => {
    t.mock.timers.tick(60_000);
    await new Promise<void>((resolve) => setImmediate(resolve));
  };
  try {
    const jt = module.get(JtClient);
    assert.equal(jt.configured, false);
    row = null;
    await poll();
    assert.equal(jt.configured, true);
    row = { ciphertext: 'unreadable' };
    await poll();
    assert.equal(jt.configured, false);
  } finally {
    await module.close();
  }
});

for (const mode of ['live', 'disabled']) {
  test(`${mode} carrier dispatch with platform credentials`, async () => {
    const module = await Test.createTestingModule({ imports: [GhnModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({ CARRIER_MODE: mode, JT_API_ACCOUNT: 'fixture', JT_PRIVATE_KEY: 'fixture' })
      .overrideProvider(PrismaService)
      .useValue({ platformSetting: { findUnique: async () => null } })
      .compile();
    try {
      for (const [token, method] of [
        [CARRIER_CREATE_GATEWAY, 'supportsCreate'],
        [CARRIER_CANCEL_GATEWAY, 'supportsCancel'],
      ] as const) {
        const port = module.get(token);
        assert.equal(port[method]('JT'), mode === 'live');
        assert.equal(port[method]('GHN'), mode === 'live');
        // FEAT-CAR-12: Viettel Post is dispatched alongside GHN and J&T in live mode.
        assert.equal(port[method]('VIETTEL_POST'), mode === 'live');
        assert.equal(port[method]('GHTK'), false);
      }
      // FEAT-CAR-10 D6 (FEAT-CAR-13 D7): the carrier label document stays off in every mode.
      const label: CarrierLabelGateway = module.get(CARRIER_LABEL_GATEWAY);
      assert.equal(label.supportsLabel('JT'), false);
      assert.equal(label.supportsLabel('GHN'), false);
      assert.equal(label.supportsLabel('VIETTEL_POST'), false);
      assert.ok(label instanceof UnconfirmedLabelGateway);
      assert.equal(module.get(CARRIER_CREATE_GATEWAY).supportsLookup('JT'), false);
      assert.equal(module.get(CARRIER_UPDATE_GATEWAY).supportsUpdate('JT'), false);
      assert.equal(module.get(CARRIER_PROBE).canProbe('sandbox', 'JT'), mode === 'live');
    } finally {
      await module.close();
    }
  });
}

/** A configured sandbox J&T client whose print always succeeds; every request path is recorded. */
const CREATE_COMMAND = '13572468-1357-4357-8357-135724681357';

function printingJt() {
  const paths: string[] = [];
  const pdf = Buffer.from('%PDF-1.4 fixture').toString('base64');
  const client = new JtClient(
    { JT_API_ACCOUNT: 'fixture', JT_PRIVATE_KEY: 'fixture', JT_API_BASE_URL: undefined },
    async () => ({ customerCode: 'fixture', password: 'fixture' }),
    async (url, init) => {
      paths.push(new URL(url).pathname);
      const json = new URLSearchParams(String(init.body)).get('bizContent')!;
      const body = JSON.parse(json);
      assert.equal(body.txlogisticId, 'SD13572468135743578357135724681357');
      assert.equal(Object.hasOwn(body, 'billCode'), false);
      return Response.json({
        code: '1',
        data: { billCode: 'JT42', txlogisticId: body.txlogisticId, base64EncodeContent: pdf },
      });
    }
  );
  const printOrders = () => paths.filter((p) => p.endsWith('/order/printOrder')).length;
  return { client, printOrders, paths };
}

const ghn = {} as GhnClient;
const unmasked = {
  allowed: true,
  carrier: 'JT',
  environment: 'sandbox',
  permissions: ['shipment:print_handover', 'pii:unmask'],
};

test('AC-CAR-13-07 a live J&T label success is served as SHIPDE_NORMALIZED while the switch is off', async () => {
  assert.equal(CARRIER_LABEL_DOCUMENT_ACTIVE, false);
  const jt = printingJt();
  const gateway = carrierLabelGateway(ghn, jt.client);
  assert.ok(gateway instanceof UnconfirmedLabelGateway);
  const f = fixture({ ...unmasked, gateway });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.equal(Object.hasOwn(view, 'carrier_document'), false);
  assert.equal(jt.printOrders(), 0);
});

test('AC-CAR-13-07 switched on, the label port dispatches J&T and returns CARRIER', async () => {
  const jt = printingJt();
  const gateway = carrierLabelGateway(ghn, jt.client, true);
  assert.equal(gateway.supportsLabel('JT'), true);
  const missing = fixture({ ...unmasked, gateway, trackingCode: 'JT42' });
  const missingLabel = await missing.service.read(missing.actor, SHIPMENT, 'c1');
  assert.equal(missingLabel.view.source, 'SHIPDE_NORMALIZED');
  assert.equal(jt.printOrders(), 0);
  const f = fixture({
    ...unmasked,
    gateway,
    trackingCode: 'JT42',
    createCommandId: CREATE_COMMAND,
  });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'CARRIER');
  assert.equal(jt.printOrders(), 1);
  assert.ok(carrierLabelGateway(null, jt.client, true) instanceof UnconfirmedLabelGateway);
});
