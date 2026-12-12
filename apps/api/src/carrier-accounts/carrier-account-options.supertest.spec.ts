import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from './carrier-vault';
import { GHN_STAGING } from '@shipde/config';
import { GhnClient } from '../ghn/ghn-client';
import { accountCredentials } from '../ghn/ghn-credentials';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';

/** FEAT-RBAC-01 follow-up 2026-12-09: the account picker read for non-connect roles. */
const tenants: string[] = [];
const vault = new CarrierVault(randomBytes(32));
const route = '/api/v1/carrier-accounts';
const stationSetting = { key: 'ghn_station_lookup', revision: randomUUID() };
let app: INestApplication;
let db: PrismaService;
let stationCalls = 0;

before(async () => {
  const ciDatabaseUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url)
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for carrier Supertests.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CAN_SERVICE_TEST } = await import('./verification-queue.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(GhnClient)
    .useFactory({
      inject: [PrismaService, CarrierVault, CapabilityRegistry],
      factory: (prisma: PrismaService, secrets: CarrierVault, registry: CapabilityRegistry) =>
        new GhnClient(GHN_STAGING, accountCredentials(prisma, secrets, registry), async (url) => {
          stationCalls++;
          return new URL(url).searchParams.get('district_id') === '2'
            ? Response.json({ code: 422, code_message: 'SECURITY_CHECK_FAILED' }, { status: 422 })
            : Response.json({ code: 200, data: [] });
        }),
    })
    .overrideProvider(CAN_SERVICE_TEST)
    .useValue((_carrier: string, env: string) => env === 'sandbox')
    .compile();
  app = module.createNestApplication();
  app.useLogger(false);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
});
after(async () => {
  try {
    if (db) {
      await db.platformSetting.deleteMany({ where: stationSetting });
      await db.merchant.deleteMany({ where: { id: { in: tenants } } });
    }
  } finally {
    await app?.close();
  }
});

async function login(
  merchant_id: string,
  role: RoleEnum = 'OWNER',
  carrier_account_scopes: string[] = ['*'],
  expired = false
) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Picker test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant_id, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + (expired ? -1000 : 3600000)),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}
async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Picker test', code: id } });
  return { id, owner: await login(id) };
}
async function connect(owner: string, shop_id: string) {
  const res = await request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', randomUUID())
    .send({
      carrier_code: 'GHN',
      alias: 'Kho ' + randomUUID().slice(0, 8),
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id, warehouse_id: null },
      external_account_ref: '12345',
      credential: { token: randomBytes(32).toString('hex') },
    })
    .expect(202);
  return res.body.data.resource_id as string;
}
const options = (token: string) =>
  request(app.getHttpServer())
    .get(route + '/options?page=1&page_size=200')
    .set('Authorization', 'Bearer ' + token);

test('station lookup enforces live merchant and account scope on cache hits and returns canonical errors', async () => {
  const s = await shop();
  const id = await connect(s.owner, s.id);
  const get = (token: string, query = 'district_id=1') =>
    request(app.getHttpServer())
      .get(route + '/' + id + '/stations?' + query)
      .set('Authorization', 'Bearer ' + token);
  await db.carrierAccount.update({
    where: { merchant_id_id: { merchant_id: s.id, id } },
    data: { status: 'ACTIVE' },
  });
  await db.platformSetting.create({ data: { ...stationSetting, enabled: true } });
  const ok = await get(s.owner).expect(200);
  assert.equal(ok.body.source, 'GHN station/get');
  assert.deepEqual(ok.body.stations, []);
  assert.equal(ok.headers['cache-control'], 'private, no-store');
  assert.deepEqual((await get(await login(s.id, 'OPS_CSKH', [id])).expect(200)).body, ok.body);
  for (const [actor, status] of [
    [(await shop()).owner, 404],
    [await login(s.id, 'OPS_CSKH', []), 404],
    [await login(s.id, 'WAREHOUSE'), 403],
    [await login(s.id, 'OWNER', ['*'], true), 401],
  ] as const)
    await get(actor).expect(status);
  for (const query of [
    '',
    'district_id=0',
    'district_id=3.5',
    'district_id=1&ward_code=a&ward_code=b',
  ]) {
    assert.equal((await get(s.owner, query).expect(400)).body.error.code, 'VALIDATION_ERROR');
  }
  assert.equal(stationCalls, 1);
  await db.platformSetting.update({ where: stationSetting, data: { enabled: false } });
  assert.equal((await get(s.owner).expect(503)).body.error.code, 'STATION_LOOKUP_DISABLED');
  assert.equal(stationCalls, 1);
  await db.platformSetting.update({ where: stationSetting, data: { enabled: true } });
  const denied = await get(s.owner, 'district_id=2').expect(422);
  assert.equal(denied.body.error.code, 'CARRIER_STATION_PERMISSION_REQUIRED');
  assert.equal(
    denied.body.error.message,
    'GHN chưa cấp quyền tra bưu cục cho tài khoản này — liên hệ GHN để mở'
  );
  await db.carrierCredentialVersion.updateMany({
    where: { merchant_id: s.id, account_id: id },
    data: { expires_at: new Date(0) },
  });
  assert.equal((await get(s.owner).expect(503)).body.error.code, 'CARRIER_UNAVAILABLE');
  await db.carrierAccount.update({
    where: { merchant_id_id: { merchant_id: s.id, id } },
    data: { carrier_code: 'GHTK' },
  });
  assert.equal((await get(s.owner).expect(409)).body.error.code, 'CARRIER_STATIONS_UNSUPPORTED');
  assert.equal(stationCalls, 2);
});

test('picker lists non-secret account metadata for roles whose job picks an account', async () => {
  const s = await shop();
  const other = await shop();
  const ids = [await connect(s.owner, s.id), await connect(s.owner, s.id)];
  await connect(other.owner, other.id);
  for (const role of ['OWNER', 'OPS_CSKH', 'ACCOUNTANT'] as const) {
    const res = await options(await login(s.id, role)).expect(200);
    assert.equal(res.headers['cache-control'], 'private, no-store');
    assert.equal(res.headers.etag, undefined);
    assert.deepEqual(res.body.meta.page_size, 200);
    const rows = res.body.data as Record<string, unknown>[];
    // Tenant isolation: the other shop's account is never listed.
    assert.deepEqual(rows.map((r) => r.id).sort(), [...ids].sort(), role);
    for (const row of rows) {
      // Whitelisted projection: no credential, vault, external reference or expiry metadata.
      assert.deepEqual(Object.keys(row).sort(), [
        'alias',
        'carrier_code',
        'environment',
        'id',
        'permission_profile',
        'status',
        'warehouse_id',
      ]);
      assert.equal(row.carrier_code, 'GHN');
      assert.equal(row.environment, 'sandbox');
    }
    assert.ok(!JSON.stringify(res.body).includes('12345'));
  }
  // The full list keeps its connect-only audience (D2).
  await request(app.getHttpServer())
    .get(route)
    .set('Authorization', 'Bearer ' + (await login(s.id, 'OPS_CSKH')))
    .expect(403);
});

test('picker keeps carrier-account scope, denies other roles and expired sessions', async () => {
  const s = await shop();
  const [first] = [await connect(s.owner, s.id), await connect(s.owner, s.id)];
  const scoped = await login(s.id, 'ACCOUNTANT', [first]);
  assert.deepEqual(
    (await options(scoped).expect(200)).body.data.map((r: { id: string }) => r.id),
    [first]
  );
  assert.deepEqual((await options(await login(s.id, 'OPS_CSKH', [])).expect(200)).body.data, []);
  for (const [token, status] of [
    [await login(s.id, 'WAREHOUSE'), 403],
    [await login(s.id, 'PLATFORM_ADMIN'), 403],
    [await login(s.id, 'OWNER', ['*'], true), 401],
  ] as const) {
    const res = await options(token).expect(status);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.body.data, undefined);
  }
  await request(app.getHttpServer())
    .get(route + '/options?page_size=201')
    .set('Authorization', 'Bearer ' + s.owner)
    .expect(400);
});
