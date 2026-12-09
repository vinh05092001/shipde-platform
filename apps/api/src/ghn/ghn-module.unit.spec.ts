import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { ShipmentCreateModule } from '../shipment-create/shipment-create.module';
import { ShipmentCancelModule } from '../shipment-cancel/shipment-cancel.module';
import { ShipmentUpdateModule } from '../shipment-update/shipment-update.module';
import { LabelsModule } from '../labels/labels.module';
import { CarrierSwitchModule } from '../carrier-switch/carrier-switch.module';
import {
  CARRIER_CREATE_GATEWAY,
  UnconfirmedCarrierGateway,
} from '../shipment-create/carrier-create-gateway';
import {
  CARRIER_CANCEL_GATEWAY,
  UnconfirmedCancelGateway,
} from '../shipment-cancel/cancel-gateway';
import {
  CARRIER_LABEL_GATEWAY,
  UnconfirmedLabelGateway,
  type CarrierLabelGateway,
} from '../labels/label-carrier-gateway';
import {
  CARRIER_UPDATE_GATEWAY,
  UnconfirmedCarrierUpdateGateway,
} from '../shipment-update/carrier-update-gateway';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';
import { GhnLabelGateway } from './ghn-gateways';
import type { GhnClient } from './ghn-client';
import { CARRIER_LABEL_DOCUMENT_ACTIVE, ghnLabelGateway } from './ghn.module';
import { fixture, SHIPMENT } from '../labels/label.unit-support';

for (const mode of ['live', 'disabled', 'mock']) {
  test(`${mode} mode selects all four gateways for shipment and switch modules`, async () => {
    const module = await Test.createTestingModule({
      imports: [
        ShipmentCreateModule,
        ShipmentCancelModule,
        ShipmentUpdateModule,
        LabelsModule,
        CarrierSwitchModule,
      ],
    })
      .overrideProvider(APP_CONFIG)
      .useValue({ CARRIER_MODE: mode, GHTK_CLIENT_SOURCE: 'test-platform' })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    try {
      const ports = [
        [CARRIER_CREATE_GATEWAY, UnconfirmedCarrierGateway, 'supportsCreate'],
        [CARRIER_CANCEL_GATEWAY, UnconfirmedCancelGateway, 'supportsCancel'],
        [CARRIER_UPDATE_GATEWAY, UnconfirmedCarrierUpdateGateway, 'supportsUpdate'],
      ] as const;
      for (const [token, disabled, supports] of ports) {
        const gateway = module.get(token);
        assert.equal(gateway instanceof disabled, mode !== 'live');
        assert.equal(gateway[supports]('GHN'), mode === 'live');
        assert.equal(gateway[supports]('GHTK'), mode === 'live' && supports !== 'supportsUpdate');
        assert.equal(gateway[supports]('JT'), false);
      }
      // D6: the GHN label document stays off in every mode until FEAT-LBL-01 Slice C.
      const label: CarrierLabelGateway = module.get(CARRIER_LABEL_GATEWAY);
      assert.equal(label.supportsLabel('GHN'), false);
      assert.ok(label instanceof UnconfirmedLabelGateway);
      assert.equal(module.get(CARRIER_PROBE).canProbe('sandbox'), mode === 'live');
      assert.equal(module.get(CARRIER_PROBE).canProbe('production'), false);
    } finally {
      await module.close();
    }
  });
}

/** A live GHN client whose print always succeeds; every label call is recorded. */
function printingClient() {
  const calls: string[] = [];
  const client = {
    label: async (_target: unknown, code: string) => {
      calls.push(code);
      return {
        kind: 'SUCCEEDED',
        format: 'PDF',
        tracking_code: code,
        content_base64: Buffer.from('%PDF-1.7 label', 'latin1').toString('base64'),
      };
    },
  } as unknown as GhnClient;
  return { client, calls };
}

const PRINT = 'shipment:print_handover';

test('AC-CAR-10-07 a live GHN label success is served as SHIPDE_NORMALIZED while the switch is off', async () => {
  assert.equal(CARRIER_LABEL_DOCUMENT_ACTIVE, false);
  const ghn = printingClient();
  const gateway = ghnLabelGateway(ghn.client);
  assert.ok(gateway instanceof UnconfirmedLabelGateway);
  const f = fixture({ gateway, allowed: true, permissions: [PRINT, 'pii:unmask'] });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.equal(Object.hasOwn(view, 'carrier_document'), false);
  assert.equal(ghn.calls.length, 0);
});

test('AC-CAR-10-07 the switch keeps the GHN printing path for Slice C; disabled mode stays unconfirmed', async () => {
  const ghn = printingClient();
  const gateway = ghnLabelGateway(ghn.client, true);
  assert.ok(gateway instanceof GhnLabelGateway);
  const f = fixture({ gateway, allowed: true, permissions: [PRINT, 'pii:unmask'] });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'CARRIER');
  assert.equal(ghn.calls.length, 1);
  assert.ok(ghnLabelGateway(null, true) instanceof UnconfirmedLabelGateway);
});

test('AC-CAR-10-08 a printer without pii:unmask gets the masked normalized label and GHN is never asked', async () => {
  const ghn = printingClient();
  const f = fixture({ gateway: ghnLabelGateway(ghn.client, true), allowed: true });
  const { view } = await f.service.read(f.actor, SHIPMENT, 'c1');
  assert.equal(view.source, 'SHIPDE_NORMALIZED');
  assert.equal(view.recipient.phone, '091****678');
  assert.equal(Object.hasOwn(view, 'carrier_document'), false);
  assert.equal(ghn.calls.length, 0);
  assert.deepEqual(f.checks, []);
  assert.equal(f.reads.includes('account'), false);
});
