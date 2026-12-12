import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CarrierAccountsController } from '../carrier-accounts/carrier-accounts.controller';
import { CarrierAccountsService } from '../carrier-accounts/carrier-accounts.service';
import { CarrierProfileService } from '../carrier-accounts/carrier-profile.service';
import { CarrierStationsService, STATION_READ } from '../ghn/carrier-stations.service';
import { GhnClient } from '../ghn/ghn-client';
import { PrismaService } from '../prisma/prisma.service';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionService } from '../session/session.service';
import { PlatformSettingsRuntime } from './platform-settings-runtime';
import { UiConfigController } from './ui-config.controller';

const key = randomBytes(25).toString('hex');
const unrelated = randomBytes(25).toString('hex');
const account = randomUUID(),
  merchantId = randomUUID(),
  userId = randomUUID(),
  sessionId = randomUUID();
const { token } = signAccessToken(
  { sub: userId, mid: merchantId, sid: sessionId, role: 'OWNER', st: 'active' },
  resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
  600
);
const revision = randomUUID();
const vault = new CarrierVault(randomBytes(32));
const rows = new Map<
  string,
  { key: string; enabled?: boolean; revision?: string; ciphertext?: string }
>();
let app: INestApplication;
let providerCalls = 0;
let failRead = false;

before(async () => {
  const tx = {
    deviceSession: { findFirst: async () => ({ id: sessionId }) },
    user: { findFirst: async () => ({ role: 'OWNER', custom_role_id: null }) },
    carrierAccount: {
      findFirst: async ({ where }: { where: { AND: { id: string; merchant_id: string }[] } }) =>
        where.AND[0].id === account && where.AND[0].merchant_id === merchantId
          ? { id: account, carrier_code: 'GHN', environment: 'sandbox' }
          : null,
    },
  };
  const mod = await Test.createTestingModule({
    controllers: [UiConfigController, CarrierAccountsController],
    providers: [
      PlatformSettingsRuntime,
      CarrierStationsService,
      { provide: CarrierVault, useValue: vault },
      {
        provide: SessionService,
        useValue: {
          validateSession: async () => ({
            userId,
            merchantId,
            sessionId,
            userRole: 'OWNER',
            shopLifecycleState: 'ACTIVE',
          }),
        },
      },
      {
        provide: PrismaService,
        useValue: {
          $transaction: (read: (db: typeof tx) => unknown) => read(tx),
          platformSetting: {
            findUnique: ({ where }: { where: { key: string } }) => {
              if (failRead) return Promise.reject(new Error(unrelated));
              return Promise.resolve(rows.get(where.key) ?? null);
            },
            findMany: ({ where }: { where: { key: { in: string[] } } }) =>
              Promise.resolve(where.key.in.flatMap((id) => rows.get(id) ?? [])),
          },
        },
      },
      {
        provide: RbacService,
        useValue: {
          resolveActorFromSession: async () => ({ userId, merchantId, sessionId }),
          getActorPermissions: async () => [STATION_READ],
        },
      },
      { provide: CarrierAccountsService, useValue: {} },
      { provide: CarrierProfileService, useValue: {} },
      {
        provide: GhnClient,
        useValue: {
          stations: {
            list: async () => {
              providerCalls++;
              return {
                source: 'GHN station/get',
                stations: [],
                fetched_at: new Date().toISOString(),
              };
            },
          },
        },
      },
    ],
  })
    .overrideGuard(RbacSeedGuard)
    .useValue({ canActivate: () => true })
    .overrideGuard(PermissionsGuard)
    .useValue({ canActivate: () => true })
    .compile();
  app = mod.createNestApplication();
  await app.init();
});
after(async () => {
  await app?.close();
});

const auth = () => ['Authorization', 'Bearer ' + token] as const;
const flags = (station: boolean, maps: boolean) => {
  rows.clear();
  rows.set('ghn_station_lookup', { key: 'ghn_station_lookup', enabled: station });
  rows.set('maps_embed', { key: 'maps_embed', enabled: maps });
  rows.set('google_maps_browser', {
    key: 'google_maps_browser',
    revision,
    ciphertext: vault.sealPlatform(
      'google_maps_browser',
      revision,
      JSON.stringify({ primary: key })
    ),
  });
  rows.set('ghn_production', {
    key: 'ghn_production',
    revision,
    ciphertext: vault.sealPlatform(
      'ghn_production',
      revision,
      JSON.stringify({ primary: unrelated, secondary: '1' })
    ),
  });
};

test('H2-01/02: authenticated private projection and independent runtime flags', async () => {
  const http = request(app.getHttpServer());
  flags(true, false);
  await http.get('/api/v1/ui-config').expect(401);
  const read = () =>
    http
      .get('/api/v1/ui-config')
      .set(...auth())
      .expect(200)
      .expect('Cache-Control', 'private, no-store');
  assert.deepEqual((await read()).body.data, { maps_embed_key: null, station_lookup: true });
  flags(false, true);
  const on = await read();
  assert.equal(on.headers.etag, undefined);
  assert.deepEqual(on.body.data, { maps_embed_key: key, station_lookup: false });
  assert.ok(!on.text.includes(unrelated));
  rows.set('google_maps_browser', {
    key: 'google_maps_browser',
    revision,
    ciphertext: randomBytes(8).toString('hex'),
  });
  assert.deepEqual((await read()).body.data, { maps_embed_key: null, station_lookup: false });
});

test('H2-02: runtime env fallback is used only when the corresponding setting is absent', async () => {
  const vars = {
    GOOGLE_MAPS_BROWSER_KEY: randomBytes(25).toString('hex'),
    GHN_STATION_LOOKUP: 'true',
    MAPS_EMBED: 'true',
  };
  const saved = Object.entries(vars).map(([name]) => [name, process.env[name]] as const);
  try {
    Object.assign(process.env, vars);
    rows.clear();
    const read = () =>
      request(app.getHttpServer())
        .get('/api/v1/ui-config')
        .set(...auth())
        .expect(200);
    const on = await read();
    assert.deepEqual(on.body.data, {
      maps_embed_key: vars.GOOGLE_MAPS_BROWSER_KEY,
      station_lookup: true,
    });
    rows.set('google_maps_browser', { key: 'google_maps_browser', revision });
    rows.set('ghn_station_lookup', { key: 'ghn_station_lookup', enabled: false });
    const cleared = await read();
    assert.deepEqual(cleared.body.data, { maps_embed_key: null, station_lookup: false });
  } finally {
    for (const [name, value] of saved) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  }
});

test('H2-03: flag changes gate even an otherwise successful station lookup, preserving tenant scope', async () => {
  const http = request(app.getHttpServer());
  const lookup = (id = account) =>
    http.get('/api/v1/carrier-accounts/' + id + '/stations?district_id=1462').set(...auth());
  flags(true, true);
  await lookup().expect(200);
  assert.equal(providerCalls, 1);
  flags(false, true);
  await lookup(randomUUID()).expect(404);
  const disabled = await lookup().expect(503);
  assert.equal(disabled.body.error.code, 'STATION_LOOKUP_DISABLED');
  assert.equal(providerCalls, 1);
  try {
    failRead = true;
    const result = await lookup().expect(503);
    assert.equal(result.body.error.code, 'CARRIER_UNAVAILABLE');
    assert.ok(!result.text.includes(unrelated));
    const config = await http
      .get('/api/v1/ui-config')
      .set(...auth())
      .expect(503);
    assert.ok(!config.text.includes(unrelated));
    assert.equal(providerCalls, 1);
  } finally {
    failRead = false;
  }
});
