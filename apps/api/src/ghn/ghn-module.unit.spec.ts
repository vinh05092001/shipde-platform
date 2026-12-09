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
import { CARRIER_LABEL_GATEWAY, UnconfirmedLabelGateway } from '../labels/label-carrier-gateway';
import {
  CARRIER_UPDATE_GATEWAY,
  UnconfirmedCarrierUpdateGateway,
} from '../shipment-update/carrier-update-gateway';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';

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
        [CARRIER_LABEL_GATEWAY, UnconfirmedLabelGateway, 'supportsLabel'],
      ] as const;
      for (const [token, disabled, supports] of ports) {
        const gateway = module.get(token);
        assert.equal(gateway instanceof disabled, mode !== 'live');
        assert.equal(gateway[supports]('GHN'), mode === 'live');
        assert.equal(gateway[supports]('GHTK'), mode === 'live' && supports !== 'supportsUpdate');
        assert.equal(gateway[supports]('JT'), false);
      }
      assert.equal(module.get(CARRIER_PROBE).canProbe('sandbox'), mode === 'live');
      assert.equal(module.get(CARRIER_PROBE).canProbe('production'), false);
    } finally {
      await module.close();
    }
  });
}
