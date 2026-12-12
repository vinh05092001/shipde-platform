import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { RoleEnum } from '@prisma/client';
import { JT_PRODUCTION } from '@shipde/config';
import request from 'supertest';
import { createApiTestModule } from '../../test-support/test-module';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CARRIER_PROBE } from '../carrier-accounts/carrier-probe';
import { APP_CONFIG } from '../config.token';
import { GhnModule } from '../ghn/ghn.module';
import { JtClient } from '../jt/jt-client';
import { withJtTracking } from '../jt/jt-trace';
import { CARRIER_CANCEL_GATEWAY } from '../shipment-cancel/cancel-gateway';
import { CARRIER_CREATE_GATEWAY } from '../shipment-create/carrier-create-gateway';
import { NoTrackingSource } from '../tracking-poll/tracking-source';
import { PrismaService } from '../prisma/prisma.service';
import { PlatformSettingsModule } from './platform-settings.module';
import { PlatformSettingsProbe } from './platform-settings-probe';
import { PlatformSettingsRuntime } from './platform-settings-runtime';

const base = '/api/v1/admin/platform-settings';
let app: INestApplication;
let db: PrismaService;
let calls = 0;
const oldToken = process.env.GHN_SANDBOX_PARTNER_TOKEN;
const oldShop = process.env.GHN_SANDBOX_PARTNER_SHOP_ID;
const oldFlag = process.env.GHN_OTP_LINKING;
const oldDatabaseMode = process.env.TEST_DB;
const gh = 'fixture-not-real-1234';
const ref = '12345678';
const vault = new CarrierVault(Buffer.alloc(32, 42));

before(async () => {
  process.env.TEST_DB = 'local'; // Global setting keys must never touch a shared test database.
  // Generated per run like other test secrets; only the last four characters are asserted.
  process.env.GHN_SANDBOX_PARTNER_TOKEN = `${randomBytes(6).toString('hex')}6789`;
  process.env.GHN_SANDBOX_PARTNER_SHOP_ID = '44443333';
  process.env.GHN_OTP_LINKING = 'true';
  const mod = await createApiTestModule({ imports: [PlatformSettingsModule, GhnModule] })
    .overrideProvider(APP_CONFIG)
    .useValue({ CARRIER_MODE: 'live', JT_API_BASE_URL: JT_PRODUCTION })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(PlatformSettingsProbe)
    .useValue({
      async check(key: string, value: { primary: string; secondary: string }) {
        if (key.startsWith('jt_')) return new PlatformSettingsProbe().check('jt_sandbox', value);
        calls++;
        assert.equal(key, 'ghn_sandbox');
        assert.deepEqual(value, { primary: gh, secondary: ref });
        return 'VERIFIED';
      },
    })
    .compile();
  app = mod.createNestApplication();
  await app.init();
  db = app.get(PrismaService);
});

after(async () => {
  for (const [key, value] of [
    ['GHN_SANDBOX_PARTNER_TOKEN', oldToken],
    ['GHN_SANDBOX_PARTNER_SHOP_ID', oldShop],
    ['GHN_OTP_LINKING', oldFlag],
    ['TEST_DB', oldDatabaseMode],
  ] as const) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await app?.close();
});

async function auth(role: RoleEnum, freshness: 'fresh' | 'stale' | 'none') {
  const userId = randomUUID();
  const merchant_id = role === 'PLATFORM_ADMIN' ? null : randomUUID();
  if (merchant_id)
    await db.merchant.create({
      data: { id: merchant_id, code: 'test-' + merchant_id, name: 'Fixture' },
    });
  await db.user.create({
    data: {
      id: userId,
      role,
      merchant_id,
      full_name: 'Fixture',
      password_hash: 'unused',
      status: 'active',
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: userId, sid, role, st: 'active', ...(merchant_id && { mid: merchant_id }) },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: userId,
      merchant_id,
      device_id: sid,
      status: 'ACTIVE',
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3600000),
      ...(freshness !== 'none' && {
        auth_assurance: 'MFA',
        mfa_verified_at: new Date(Date.now() - (freshness === 'fresh' ? 0 : 86400000)),
      }),
    },
  });
  return { bearer: 'Bearer ' + token, userId };
}

test('G3-01: anonymous, wrong role, missing and stale MFA cannot read or change', async () => {
  const http = request(app.getHttpServer());
  await http.get(base).expect(401);
  for (const actor of [
    await auth('OWNER', 'fresh'),
    await auth('PLATFORM_ADMIN', 'none'),
    await auth('PLATFORM_ADMIN', 'stale'),
  ]) {
    await http.get(base).set('Authorization', actor.bearer).expect(403);
    await http
      .put(base + '/maps_embed')
      .set('Authorization', actor.bearer)
      .send({ revision: null, value: true })
      .expect(403);
    await http
      .post(base + '/ghn_sandbox/check')
      .set('Authorization', actor.bearer)
      .expect(403);
  }
  assert.equal(calls, 0);
});

test('G3-02–05: seal, redact, reject stale writes, test exact saved pair, then clear', async () => {
  const http = request(app.getHttpServer());
  const { bearer, userId } = await auth('PLATFORM_ADMIN', 'fresh');
  const get = () => http.get(base).set('Authorization', bearer);
  const put = (key: string, revision: string | null, value: unknown) =>
    http
      .put(base + '/' + key)
      .set('Authorization', bearer)
      .send({ revision, value });
  const check = (key: string) =>
    http.post(base + '/' + key + '/check').set('Authorization', bearer);
  const settings = app.get(PlatformSettingsRuntime);
  const prior = (await get().expect(200).expect('Cache-Control', 'private, no-store')).body.data;
  assert.equal(prior.find((v: { key: string }) => v.key === 'ghn_sandbox').primary_suffix, '6789');
  assert.deepEqual(await settings.ghnPartner('sandbox'), {
    token: process.env.GHN_SANDBOX_PARTNER_TOKEN,
    shopId: '44443333',
  });
  assert.equal(await settings.flag('ghn_otp_linking'), true);
  await put('ghn_sandbox', null, { primary: 'short', secondary: 'not-a-number' }).expect(400);
  const value = { primary: gh, secondary: ref };
  const first = await put('ghn_sandbox', null, value).expect(200);
  const row = await db.platformSetting.findUniqueOrThrow({ where: { key: 'ghn_sandbox' } });
  assert.ok(row.ciphertext && !row.ciphertext.includes(gh) && !row.ciphertext.includes(ref));
  assert.throws(() => vault.openPlatform('ghn_production', row.revision, row.ciphertext ?? ''));
  assert.equal(first.body.data.primary_suffix, '1234');
  assert.equal(first.body.data.secondary_suffix, '5678');
  assert.ok(!first.text.includes(gh) && !first.text.includes(ref));
  assert.deepEqual(await settings.carrier('ghn_sandbox'), value);
  assert.deepEqual(await settings.ghnPartner('sandbox'), { token: gh, shopId: ref });
  assert.equal(await settings.carrier('ghn_production', null), null);
  assert.equal((await check('ghn_sandbox').expect(200)).body.data.result, 'VERIFIED');
  assert.equal(calls, 1);
  await put('ghn_sandbox', null, value).expect(409);
  const rotate = await put('ghn_sandbox', row.revision, {
    primary: 'new-fixture-abcd',
    secondary: '1234',
  }).expect(200);
  assert.equal(rotate.body.data.secondary_suffix, null);
  const clear = await put('ghn_sandbox', rotate.body.data.revision, null).expect(200);
  assert.equal(clear.body.data.source, 'CLEARED');
  assert.equal(await settings.carrier('ghn_sandbox'), null);
  assert.equal(await settings.ghnPartner('sandbox'), null);
  assert.equal((await check('ghn_sandbox').expect(200)).body.data.result, 'UNSET');
  await put('ghn_otp_linking', null, false).expect(200);
  assert.equal(await settings.flag('ghn_otp_linking'), false);
  await put('jt_sandbox', null, { primary: 'jt-key-fixture', secondary: 'partner-code' }).expect(
    200
  );
  assert.equal((await check('jt_sandbox').expect(200)).body.data.result, 'TEST_ACCOUNT_REQUIRED');
  await put('google_maps_browser', null, { primary: 'maps-fixture-abcd' }).expect(200);
  assert.equal(await settings.maps(), null);
  await put('maps_embed', null, true).expect(200);
  assert.deepEqual(await settings.maps(), { primary: 'maps-fixture-abcd' });
  const audit = await db.auditLog.findMany({
    where: { user_id: userId, action: 'platform.settings.changed' },
  });
  assert.equal(audit.length, 7);
  assert.ok(audit.every((event) => event.merchant_id === null));
  assert.ok(
    !JSON.stringify(audit).includes(gh) && !JSON.stringify(audit).includes('maps-fixture-abcd')
  );
  assert.ok(!(await get().expect(200)).text.includes('maps-fixture-abcd'));
});

test('a running live instance enables, rotates and clears J&T credentials', async (t) => {
  const { bearer } = await auth('PLATFORM_ADMIN', 'fresh');
  const put = (revision: string | null, value: unknown) =>
    request(app.getHttpServer())
      .put(base + '/jt_production')
      .set('Authorization', bearer)
      .send({ revision, value })
      .expect(200);
  const jt = app.get(JtClient);
  const probe = app.get(CARRIER_PROBE);
  const create = app.get(CARRIER_CREATE_GATEWAY);
  const cancel = app.get(CARRIER_CANCEL_GATEWAY);
  const tracking = withJtTracking(new NoTrackingSource(), jt, true);
  const sent: { account: string | null; digest: string | null; json: string | null }[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    sent.push({
      account: headers.get('apiAccount'),
      digest: headers.get('digest'),
      json: new URLSearchParams(String(init.body)).get('bizContent'),
    });
    return Response.json({ code: 1, data: { price: 12000 } });
  });
  const check = () =>
    jt.probe(
      {
        environment: 'production',
        shopId: 'fixture-shop',
        token: JSON.stringify({ customerCode: 'fixture-shop', password: 'fixture-password' }),
      },
      AbortSignal.timeout(2000)
    );
  function assertCapabilities(enabled: boolean) {
    assert.equal(jt.configured, enabled);
    assert.equal(probe.jtCertificationPending, !enabled);
    assert.equal(probe.canProbe('production', 'JT'), enabled);
    assert.equal(probe.canProbe('sandbox', 'JT'), false);
    assert.equal(create.supportsCreate('JT'), enabled);
    assert.equal(cancel.supportsCancel('JT'), enabled);
    assert.equal(tracking.carriers.includes('JT'), enabled);
  }
  assertCapabilities(false);
  const saved = await put(null, { primary: 'first-fixture', secondary: 'first-account' });
  assertCapabilities(true);
  assert.equal((await check()).kind, 'ACCOUNT_VERIFIED');
  const rotated = await put(saved.body.data.revision, {
    primary: 'rotated-fixture',
    secondary: 'rotated-account',
  });
  assertCapabilities(true);
  assert.equal((await check()).kind, 'ACCOUNT_VERIFIED');
  await put(rotated.body.data.revision, null);
  assertCapabilities(false);
  assert.equal((await check()).kind, 'UNAVAILABLE');
  assert.deepEqual(
    sent.map((call) => call.account),
    ['first-account', 'rotated-account']
  );
  for (const [i, key] of ['first-fixture', 'rotated-fixture'].entries())
    assert.equal(
      sent[i].digest,
      createHash('md5')
        .update(sent[i].json + key)
        .digest('base64')
    );
});
