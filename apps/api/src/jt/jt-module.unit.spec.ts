import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Test } from '@nestjs/testing';
import { APP_CONFIG } from '../config.token';
import { GhnModule } from '../ghn/ghn.module';
import { PrismaService } from '../prisma/prisma.service';
import { CARRIER_CREATE_GATEWAY } from '../shipment-create/carrier-create-gateway';
import { CARRIER_CANCEL_GATEWAY } from '../shipment-cancel/cancel-gateway';
import { CARRIER_LABEL_GATEWAY } from '../labels/label-carrier-gateway';
import { CARRIER_UPDATE_GATEWAY } from '../shipment-update/carrier-update-gateway';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';

for (const mode of ['live', 'disabled']) {
  test(`${mode} carrier dispatch with platform credentials`, async () => {
    const module = await Test.createTestingModule({ imports: [GhnModule] })
      .overrideProvider(APP_CONFIG)
      .useValue({ CARRIER_MODE: mode, JT_API_ACCOUNT: 'fixture', JT_PRIVATE_KEY: 'fixture' })
      .overrideProvider(PrismaService)
      .useValue({})
      .compile();
    try {
      for (const [token, method] of [
        [CARRIER_CREATE_GATEWAY, 'supportsCreate'],
        [CARRIER_CANCEL_GATEWAY, 'supportsCancel'],
        [CARRIER_LABEL_GATEWAY, 'supportsLabel'],
      ] as const) {
        const port = module.get(token);
        assert.equal(port[method]('JT'), mode === 'live');
        assert.equal(port[method]('GHN'), mode === 'live');
        assert.equal(port[method]('VIETTEL_POST'), false);
      }
      assert.equal(module.get(CARRIER_CREATE_GATEWAY).supportsLookup('JT'), false);
      assert.equal(module.get(CARRIER_UPDATE_GATEWAY).supportsUpdate('JT'), false);
      assert.equal(module.get(CARRIER_PROBE).canProbe('sandbox', 'JT'), mode === 'live');
    } finally {
      await module.close();
    }
  });
}
