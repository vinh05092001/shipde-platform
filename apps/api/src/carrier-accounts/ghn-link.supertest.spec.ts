import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID, randomBytes } from 'node:crypto';
import { before, after, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PlatformSettingsRuntime } from '../platform-settings/platform-settings-runtime';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { intent, otp, partner, settings, testActor, testShop } from './ghn-link-fixtures.spec';
import { accountCredentials } from '../ghn/ghn-credentials';
import { CarrierVault } from './carrier-vault';
import { GHN_AFFILIATE_CLIENT } from './ghn-link.service';
import type { CarrierProbe } from './carrier-probe';
const tenants: string[] = [];
const shopToken = randomUUID();
let sends = 0;
let probes = 0;
const vault = new CarrierVault(randomBytes(32));
let app: INestApplication, db: PrismaService;
let priorShopVisible = true;
let joins = 0,
  visible = true;
let answer: { kind: string; code?: string; reason?: string } = { kind: 'GRANTED' };
const probe: CarrierProbe = {
  canProbe: (e) => e === 'sandbox',
  probe: async (input) => {
    probes++;
    assert.ok(input.token === partner.token || input.token === shopToken);
    return {
      kind: 'AUTHENTICATED',
      shops: visible && (input.token !== shopToken || priorShopVisible) ? [input.shopId!] : [],
    };
  },
};
before(async () => {
  const ciUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciUrl;
  const parsed = url ? URL.parse(url) : null;
  const postgres = parsed?.protocol === 'postgresql:' || parsed?.protocol === 'postgres:';
  if (!url || !postgres || !parsed?.hostname || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for GHN link Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CARRIER_PROBE } = await import('./carrier-probe.js');
  const { ConnectQueueConsumer } = await import('./connect-consumer.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PlatformSettingsRuntime)
    .useValue(settings)
    .overrideProvider(GHN_AFFILIATE_CLIENT)
    .useValue(() => ({
      sendOtp: async (credential: typeof partner) => {
        assert.deepEqual(credential, partner);
        sends++;
        return { kind: 'SENT', ttl: 120 };
      },
      join: async () => {
        joins++;
        return answer;
      },
    }))
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CARRIER_PROBE)
    .useValue(probe)
    .compile();
  app = module.createNestApplication();
  app.useLogger(false);
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  const consumer = app.get(ConnectQueueConsumer);
  consumer.onModuleDestroy();
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

const shop = () => testShop(db, tenants);
const post = (owner: string, route: string, body: object) =>
  request(app.getHttpServer())
    .post('/api/v1/carrier-accounts/ghn-link/' + route)
    .set('Authorization', 'Bearer ' + owner)
    .send(body);
test('availability, tenant-bound intent, masked audit, partner-mode credential and exact-shop probe', async () => {
  const a = await shop(),
    b = await shop(),
    body = intent();
  const availability = () =>
    request(app.getHttpServer())
      .get('/api/v1/carrier-accounts/ghn-link/availability')
      .set('Authorization', 'Bearer ' + a.owner);
  for (const flag of [false, true]) {
    settings.enabled = flag;
    settings.configured = !flag;
    assert.deepEqual((await availability().expect(200)).body.data.environments, []);
    for (const route of ['otp', 'verify'])
      assert.equal(
        (await post(a.owner, route, body).expect(503)).body.error.code,
        'CARRIER_LINKING_UNAVAILABLE'
      );
  }
  settings.configured = true;
  assert.deepEqual((await availability().expect(200)).body.data.environments, ['sandbox']);
  await post(a.owner, 'otp', { ...body, warehouse_id: randomUUID() }).expect(403);
  const sent = (await post(a.owner, 'otp', body).expect(200)).body.data;
  assert.equal(sent.ttl, 120);
  assert.equal(
    (await post(a.owner, 'otp', body).expect(429)).body.error.code,
    'OTP_RESEND_COOLDOWN'
  );
  const confirm = { link_id: sent.link_id, otp };
  await post(b.owner, 'verify', confirm).expect(404);
  const count = joins;
  const result = (await post(a.owner, 'verify', confirm).expect(200)).body.data;
  assert.equal(result.status, 'CONNECTED');
  assert.deepEqual((await post(a.owner, 'verify', confirm).expect(200)).body.data, result);
  assert.equal(joins, count + 1);
  const account = await db.carrierAccount.findFirstOrThrow({
    where: { id: result.account_id, merchant_id: a.id },
  });
  assert.equal(account.credential_mode, 'PLATFORM_PARTNER');
  assert.equal(account.external_account_ref, String(body.shop_id));
  const version = await db.carrierCredentialVersion.findFirstOrThrow({
    where: { merchant_id: a.id, account_id: account.id },
  });
  const open = accountCredentials(
    db,
    vault,
    { check: async () => ({ allowed: true, outcome: 'SUPPORTED' }) },
    'GHN',
    settings
  );
  assert.deepEqual(
    await open(
      {
        merchant_id: a.id,
        carrier_account_id: account.id,
        carrier_code: 'GHN',
        environment: 'sandbox',
      },
      false
    ),
    { token: partner.token, shopId: String(body.shop_id) }
  );
  const logs = await db.auditLog.findMany({
    where: { merchant_id: a.id, entity_type: 'ghn_link' },
  });
  assert.deepEqual(logs.map((l) => l.action).sort(), [
    'carrier.link.created',
    'carrier.link.verified',
  ]);
  const sinks = JSON.stringify([
    sent,
    logs,
    version,
    await db.ghnPendingLink.findMany({ where: { merchant_id: a.id } }),
  ]);
  for (const secret of [partner.token, body.phone]) assert.ok(!sinks.includes(secret));
  assert.ok(!JSON.stringify(logs).includes(sent.link_id.split('.')[1]));
  assert.ok(!JSON.stringify(logs.map((l) => l.new_value)).includes(otp));
});

test('OTP rejects an active GHN partner binding at another merchant and allows the owner to re-link', async () => {
  const a = await shop(),
    b = await shop();
  const relink = intent();
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: a.id,
      carrier_code: 'GHN',
      credential_mode: 'PLATFORM_PARTNER',
      status: 'ACTIVE',
      label: randomUUID(),
      environment: relink.environment,
      encrypted_credentials: randomUUID(),
      external_account_ref: String(relink.shop_id),
    },
  });
  const before = sends;
  const denied = await post(b.owner, 'otp', relink).expect(409);
  assert.deepEqual(denied.body.error, {
    code: 'CARRIER_STORE_ALREADY_LINKED',
    message: 'Cửa hàng GHN này đã được liên kết với một nhà bán hàng khác.',
    retryable: false,
  });
  assert.equal(sends, before);
  assert.equal(await db.ghnPendingLink.count({ where: { merchant_id: b.id } }), 0);
  await post(a.owner, 'otp', relink).expect(200);
  assert.equal(sends, before + 1);
  for (const overrides of [
    { environment: 'production' },
    { status: 'REVOKED' },
    { credential_mode: 'SHOP_TOKEN' },
  ]) {
    await db.carrierAccount.update({
      where: { id: account.id, merchant_id: a.id },
      data: {
        environment: 'sandbox',
        status: 'ACTIVE',
        credential_mode: 'PLATFORM_PARTNER',
        ...overrides,
      },
    });
    await post(b.owner, 'otp', { ...intent(), shop_id: relink.shop_id }).expect(200);
  }
});

test('a handle-only check leaves a pending OTP untouched, provisions a saved grant once and reads it back', async () => {
  const { id, owner } = await shop();
  const other = await shop();
  const { link_id } = (await post(owner, 'otp', intent()).expect(200)).body.data;
  const check = { link_id };
  const dispatches = [sends, joins];
  await post(other.owner, 'verify', check).expect(404);
  assert.deepEqual((await post(owner, 'verify', check).expect(200)).body.data, {
    status: 'RECONCILE',
  });
  const link = await db.ghnPendingLink.findFirstOrThrow({ where: { merchant_id: id } });
  assert.equal(link.state, 'PENDING');
  assert.equal(link.attempts, 0);
  assert.equal(await db.carrierAccount.count({ where: { merchant_id: id } }), 0);
  // Simulate interruption after recording GHN's grant, before creating the account.
  await db.ghnPendingLink.update({
    where: { id: link.id, merchant_id: id },
    data: { state: 'GRANTED', attempts: 5, expires_at: new Date(0) },
  });
  const result = (await post(owner, 'verify', check).expect(200)).body.data;
  assert.equal(result.status, 'CONNECTED');
  assert.equal(
    await db.carrierAccount.count({
      where: { id: result.account_id, merchant_id: id, status: 'ACTIVE' },
    }),
    1
  );
  const connected = await db.ghnPendingLink.findFirstOrThrow({
    where: { id: link.id, merchant_id: id },
  });
  assert.equal(connected.state, 'VERIFIED');
  assert.equal(connected.attempts, 5);
  const reads = probes;
  const auditCount = await db.auditLog.count({ where: { merchant_id: id } });
  assert.deepEqual((await post(owner, 'verify', check).expect(200)).body.data, result);
  assert.equal(probes, reads);
  assert.equal(await db.carrierAccount.count({ where: { merchant_id: id } }), 1);
  assert.equal(await db.auditLog.count({ where: { merchant_id: id } }), auditCount);
  assert.deepEqual(
    await db.ghnPendingLink.findFirstOrThrow({ where: { id: link.id, merchant_id: id } }),
    connected
  );
  assert.deepEqual([sends, joins], dispatches);
});

test('recovery requires the full handle for this challenge and actor before returning a saved result', async () => {
  const { id, owner } = await shop();
  const sameMerchantActor = await testActor(db, id);
  const issue = async (): Promise<string> =>
    (await post(owner, 'otp', intent()).expect(200)).body.data.link_id;
  const link_id = await issue();
  const [challengeId, sealed] = link_id.split('.');
  const [, otherSealed] = (await issue()).split('.');
  const [version, iv, tag, ciphertext] = sealed.split(':');
  const otherChallenge = { link_id: challengeId + '.' + otherSealed };
  const shortenedTag = {
    link_id: `${challengeId}.${version}:${iv}:${tag.slice(0, 24)}:${ciphertext}`,
  };
  const where = { id: challengeId, merchant_id: id };
  await db.ghnPendingLink.update({ where, data: { state: 'GRANTED', attempts: 1 } });

  for (const state of ['GRANTED', 'VERIFIED']) {
    const link = await db.ghnPendingLink.findFirstOrThrow({ where });
    assert.equal(link.state, state);
    const effects = [sends, joins, probes];
    const accounts = await db.carrierAccount.findMany({ where: { merchant_id: id } });
    const audits = await db.auditLog.count({ where: { merchant_id: id } });
    await post(owner, 'verify', otherChallenge).expect(400);
    await post(owner, 'verify', shortenedTag).expect(400);
    await post(sameMerchantActor, 'verify', { link_id }).expect(404);
    assert.deepEqual(await db.ghnPendingLink.findFirstOrThrow({ where }), link);
    assert.deepEqual(await db.carrierAccount.findMany({ where: { merchant_id: id } }), accounts);
    assert.equal(await db.auditLog.count({ where: { merchant_id: id } }), audits);
    assert.deepEqual([sends, joins, probes], effects);

    if (state === 'GRANTED')
      assert.equal(
        (await post(owner, 'verify', { link_id }).expect(200)).body.data.status,
        'CONNECTED'
      );
  }
});

test('a post-grant alias conflict keeps recovery on the original link', async () => {
  const { id, owner } = await shop();
  const body = intent();
  const { link_id } = (await post(owner, 'otp', body).expect(200)).body.data;
  const existing = await db.carrierAccount.create({
    data: {
      merchant_id: id,
      carrier_code: 'GHN',
      label: body.alias,
      encrypted_credentials: randomUUID(),
    },
  });
  answer = { kind: 'GRANTED' };
  const dispatches = [sends, joins + 1];
  for (const input of [{ link_id, otp }, { link_id }]) {
    const reply = await post(owner, 'verify', input).expect(409);
    assert.equal(reply.body.error.code, 'CARRIER_ACCOUNT_ALIAS_CONFLICT');
  }
  const link = await db.ghnPendingLink.findFirstOrThrow({ where: { merchant_id: id } });
  assert.equal(link.state, 'GRANTED');
  assert.equal(link.account_id, null);
  await db.carrierAccount.update({ where: { id: existing.id }, data: { label: randomUUID() } });
  const result = (await post(owner, 'verify', { link_id }).expect(200)).body.data;
  assert.equal(result.status, 'CONNECTED');
  assert.notEqual(result.account_id, existing.id);
  assert.deepEqual([sends, joins], dispatches);
});

test('expired challenges never dispatch and five refused codes exhaust the attempt budget', async () => {
  const { id, owner } = await shop();
  const send = async () => (await post(owner, 'otp', intent()).expect(200)).body.data.link_id;
  const old = await send();
  await db.ghnPendingLink.updateMany({
    where: { merchant_id: id },
    data: { expires_at: new Date(0) },
  });
  const count = joins;
  await post(owner, 'verify', { link_id: old, otp }).expect(410);
  const link_id = await send();
  answer = { kind: 'REFUSED', code: 'OTP_NOT_VALID', reason: 'Mã OTP không hợp lệ' };
  for (let i = 0; i < 6; i++) {
    const reply = await post(owner, 'verify', { link_id, otp }).expect(i < 4 ? 400 : 429);
    assert.equal(reply.body.error.code, i < 4 ? 'OTP_NOT_VALID' : 'OTP_ATTEMPT_LIMIT');
  }
  assert.equal(joins, count + 5);
  assert.ok(
    (await db.auditLog.count({ where: { merchant_id: id, action: 'carrier.link.failed' } })) >= 5
  );
});
test('uncertain mutation remains in reconciliation even for a partner-visible shop and is never replayed', async () => {
  const { owner, id } = await shop(),
    body = intent();
  const { link_id } = (await post(owner, 'otp', body).expect(200)).body.data;
  const count = joins;
  answer = { kind: 'UNKNOWN' };
  for (const found of [false, true]) {
    visible = found;
    assert.deepEqual((await post(owner, 'verify', { link_id, otp }).expect(200)).body.data, {
      status: 'RECONCILE',
    });
  }
  await post(owner, 'otp', body).expect(409);
  assert.equal(joins, count + 1);
  assert.equal(await db.carrierAccount.count({ where: { merchant_id: id } }), 0);
  assert.equal(
    (await db.ghnPendingLink.findFirstOrThrow({ where: { merchant_id: id } })).state,
    'RECONCILE'
  );
});

test('existing independently verified tenant binding resolves a lost affiliate response after an exact-store lookup', async () => {
  const { id, owner } = await shop(),
    body = intent();
  visible = true;
  const legacy = await request(app.getHttpServer())
    .post('/api/v1/carrier-accounts')
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', randomUUID())
    .send({
      carrier_code: 'GHN',
      alias: 'Existing binding',
      permission_profile: 'OBSERVE',
      environment: 'sandbox',
      scope: { shop_id: id, warehouse_id: null },
      external_account_ref: String(body.shop_id),
      credential: { token: shopToken },
    })
    .expect(202);
  const { ConnectQueueConsumer } = await import('./connect-consumer.js');
  await app
    .get(ConnectQueueConsumer)
    .run({ merchantId: id, accountId: legacy.body.data.resource_id });
  const { link_id } = (await post(owner, 'otp', body).expect(200)).body.data;
  answer = { kind: 'UNKNOWN' };
  visible = false;
  const count = joins;
  assert.equal(
    (await post(owner, 'verify', { link_id, otp }).expect(200)).body.data.status,
    'RECONCILE'
  );
  visible = true;
  priorShopVisible = false;
  assert.equal(
    (await post(owner, 'verify', { link_id, otp }).expect(200)).body.data.status,
    'RECONCILE'
  );
  priorShopVisible = true;
  const link = await db.ghnPendingLink.findFirstOrThrow({ where: { merchant_id: id } });
  const where = { id: link.id, merchant_id: id };
  const accounts = await db.carrierAccount.findMany({ where: { merchant_id: id } });
  const audits = await db.auditLog.count({ where: { merchant_id: id } });
  const effects = [sends, joins, probes];
  for (const state of ['SUBMITTING', 'RECONCILE'] as const) {
    const pending = await db.ghnPendingLink.update({
      where,
      data: { state, attempts: 5, expires_at: new Date(0) },
    });
    assert.deepEqual((await post(owner, 'verify', { link_id }).expect(200)).body.data, {
      status: 'RECONCILE',
    });
    assert.deepEqual(await db.ghnPendingLink.findFirstOrThrow({ where }), pending);
    assert.deepEqual(await db.carrierAccount.findMany({ where: { merchant_id: id } }), accounts);
    assert.equal(await db.auditLog.count({ where: { merchant_id: id } }), audits);
    assert.deepEqual([sends, joins, probes], effects);
  }
  assert.equal(
    (await post(owner, 'verify', { link_id, otp }).expect(200)).body.data.status,
    'CONNECTED'
  );
  assert.equal(joins, count + 1);
});
