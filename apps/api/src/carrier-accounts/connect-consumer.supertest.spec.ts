import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { Test } from '@nestjs/testing';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { CarrierVault } from './carrier-vault';
import type { CarrierProbes, ProbeInput } from './carrier-probe';
import { GhtkClient } from '../ghtk/ghtk-client';
import type { ConnectQueueConsumer } from './connect-consumer';

const tenants: string[] = [];
const vault = new CarrierVault(randomBytes(32));
const route = '/api/v1/carrier-accounts';
// Scripted stub, no network: only sandbox has an endpoint, so production stays closed.
const calls: ProbeInput[] = [];
const ghtkTokens: string[] = [];
const probe: CarrierProbes = {
  ghtk: new GhtkClient(
    undefined,
    'test-platform',
    async () => null,
    async (url, init) => {
      assert.ok(url.endsWith('/services/authenticated'));
      ghtkTokens.push(new Headers(init.headers).get('Token')!);
      return Response.json({ success: true });
    }
  ),
  canProbe: (env) => env === 'sandbox',
  probe: async (input) => (calls.push(input), { kind: 'AUTHENTICATED', shops: ['12345'] }),
};
let app: INestApplication;
let db: PrismaService;
let consumer: ConnectQueueConsumer;

before(async () => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const ciUrl =
    process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url = process.env.DATABASE_URL?.trim() || ciUrl;
  const parsed = url ? URL.parse(url) : null;
  const postgres = parsed?.protocol === 'postgresql:' || parsed?.protocol === 'postgres:';
  if (!url || !postgres || !parsed?.hostname || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] DATABASE_URL must be injected for connect consumer Supertests.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CARRIER_PROBE } = await import('./carrier-probe.js');
  const { ConnectQueueConsumer } = await import('./connect-consumer.js');
  // CAN_SERVICE_TEST is not overridden: connect opens through the real consumer gate (D9).
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CARRIER_PROBE)
    .useValue(probe)
    .compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  consumer = app.get(ConnectQueueConsumer);
  // Runs are driven by the tests, scoped to their own shop; the scheduled timer stays off.
  consumer.onModuleDestroy();
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Connect consumer test', code: id } });
  const user = await db.user.create({
    data: {
      merchant_id: id,
      role: 'OWNER',
      status: 'active',
      full_name: 'Connect consumer test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: id, role: 'OWNER', st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      merchant_id: id,
      user_id: user.id,
      device_id: sid,
      status: 'ACTIVE',
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return { id, owner: token };
}

function connect(
  owner: string,
  shop_id: string,
  key: string,
  token: string,
  environment: string,
  carrier: 'GHN' | 'GHTK' = 'GHN'
) {
  return request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + owner)
    .set('Idempotency-Key', key)
    .send({
      carrier_code: carrier,
      alias: 'Kho ' + key,
      permission_profile: 'OBSERVE',
      environment,
      scope: { shop_id, warehouse_id: null },
      external_account_ref: carrier === 'GHN' ? '12345' : null,
      credential: { token },
    });
}
const requestRow = (merchant_id: string, id: string) =>
  db.carrierTestRequest.findFirstOrThrow({ where: { merchant_id, id } });
const accountStatus = async (merchant_id: string, id: string) =>
  (await db.carrierAccount.findFirstOrThrow({ where: { merchant_id, id } })).status;

test('AC-CAR-04-08 connect opens for a configured environment and its request is tested once', async () => {
  const a = await shop();
  const b = await shop();
  const token = randomBytes(32).toString('hex');
  const key = randomUUID();
  const accepted = (await connect(a.owner, a.id, key, token, 'sandbox').expect(202)).body.data;
  const closed = await connect(a.owner, a.id, randomUUID(), token, 'production').expect(503);
  assert.equal(closed.body.error.code, 'CARRIER_VERIFICATION_UNAVAILABLE');
  const other = (await connect(b.owner, b.id, randomUUID(), token, 'sandbox').expect(202)).body;

  const before = calls.length;
  const first = await consumer.run({ merchantId: a.id });
  assert.deepEqual(first, { claimed: 1, recorded: 1, lost: 0, failed: 0 });
  assert.deepEqual(calls.slice(before), [
    { carrierCode: 'GHN', environment: 'sandbox', token, shopId: '12345' },
  ]);
  const row = await requestRow(a.id, accepted.command_id);
  assert.equal(row.status, 'SUCCEEDED');
  assert.equal(row.account_status, 'ACTIVE');
  assert.equal(row.claim_token, null);
  assert.equal(row.attempts, 1);
  assert.equal(await accountStatus(a.id, accepted.resource_id), 'ACTIVE');
  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: a.id, action: 'carrier.test.completed' },
  });
  assert.equal(audit.actor, 'system:carrier-connect-consumer');
  assert.equal(JSON.stringify(audit).includes(token), false);

  // Once per command identity: a second run and a replay of the key test nothing again.
  assert.equal((await consumer.run({ merchantId: a.id })).claimed, 0);
  const replay = await connect(a.owner, a.id, key, token, 'sandbox').expect(202);
  assert.equal(replay.body.data.command_id, accepted.command_id);
  assert.equal(calls.length, before + 1);
  // The other shop's request was outside the scoped run and is still queued.
  assert.equal((await requestRow(b.id, other.data.command_id)).status, 'PENDING');
});

test('G1-03/05 reads only the scoped CONNECT receipt without calling the carrier again', async () => {
  const a = await shop();
  const b = await shop();
  const token = 'fixture-' + randomUUID();
  const {
    body: { data },
  } = await connect(a.owner, a.id, randomUUID(), token, 'sandbox').expect(202);
  const url = `${route}/${data.resource_id}/connect-result/${data.command_id}`;
  const read = (owner: string, path = url) =>
    request(app.getHttpServer())
      .get(path)
      .set('Authorization', 'Bearer ' + owner);

  const pending = await read(a.owner).expect(200).expect('Cache-Control', 'private, no-store');
  assert.equal(pending.headers.etag, undefined);
  assert.deepEqual(pending.body.data, { ...data, result: null });
  await read(b.owner).expect(404);
  await read(a.owner, url.replace(data.command_id, randomUUID())).expect(404);
  await read(a.owner, url.replace(data.command_id, 'bad-id')).expect(400);
  await request(app.getHttpServer()).get(url).expect(401);

  const before = calls.length;
  assert.equal((await consumer.run({ merchantId: a.id })).recorded, 1);
  const done = await read(a.owner).expect(200);
  assert.equal(done.body.data.status, 'SUCCEEDED');
  assert.deepEqual(done.body.data.result.capabilities, ['AUTHENTICATE', 'SHOP_ACCESS']);
  assert.ok(!JSON.stringify(done.body).includes(token));
  assert.equal(calls.length, before + 1);

  const manual = await request(app.getHttpServer())
    .post(`${route}/${data.resource_id}/test`)
    .set('Authorization', 'Bearer ' + a.owner)
    .set('Idempotency-Key', randomUUID())
    .expect(202);
  await read(a.owner, url.replace(data.command_id, manual.body.data.command_id)).expect(404);
});

test('GHTK queued and manual tests use the encrypted shop token and record only authentication', async () => {
  const s = await shop();
  const token = randomBytes(32).toString('hex');
  const data = (await connect(s.owner, s.id, randomUUID(), token, 'sandbox', 'GHTK').expect(202))
    .body.data;
  const before = ghtkTokens.length;
  assert.equal((await consumer.run({ merchantId: s.id })).recorded, 1);
  assert.deepEqual((await requestRow(s.id, data.command_id)).capabilities, ['AUTHENTICATE']);
  assert.equal(await accountStatus(s.id, data.resource_id), 'ACTIVE');
  const res = await request(app.getHttpServer())
    .post(route + '/' + data.resource_id + '/test')
    .set('Authorization', 'Bearer ' + s.owner)
    .set('Idempotency-Key', randomUUID())
    .expect(202);
  assert.deepEqual(res.body.data.result.capabilities, ['AUTHENTICATE']);
  assert.deepEqual(ghtkTokens.slice(before), [token, token]);
  assert.ok(!JSON.stringify(res.body).includes(token));

  const configured = probe.ghtk;
  try {
    probe.ghtk = new GhtkClient(undefined, undefined, async () => null);
    const refused = await request(app.getHttpServer())
      .post(route + '/' + data.resource_id + '/test')
      .set('Authorization', 'Bearer ' + s.owner)
      .set('Idempotency-Key', randomUUID())
      .expect(503);
    assert.equal(refused.body.error.code, 'CARRIER_VERIFICATION_UNAVAILABLE');
    assert.match(refused.body.error.message, /GHTK_CLIENT_SOURCE/);
    assert.equal(ghtkTokens.length, before + 2);
  } finally {
    probe.ghtk = configured;
  }
});

test('AC-CAR-04-08 a lost consumer leaves the request recoverable after its lease', async () => {
  const s = await shop();
  const token = randomBytes(32).toString('hex');
  const res = await connect(s.owner, s.id, randomUUID(), token, 'sandbox').expect(202);
  const id = res.body.data.command_id as string;
  // A consumer claimed the request and died before recording anything.
  await db.carrierTestRequest.update({
    where: { id },
    data: { claim_token: randomUUID(), lease_until: new Date(Date.now() + 3600000), attempts: 1 },
  });
  const before = calls.length;
  assert.equal((await consumer.run({ merchantId: s.id })).claimed, 0);
  assert.equal((await requestRow(s.id, id)).status, 'PENDING');
  await db.carrierTestRequest.update({
    where: { id },
    data: { lease_until: new Date(Date.now() - 1000) },
  });
  assert.deepEqual(await consumer.run({ merchantId: s.id }), {
    claimed: 1,
    recorded: 1,
    lost: 0,
    failed: 0,
  });
  const row = await requestRow(s.id, id);
  assert.equal(row.status, 'SUCCEEDED');
  assert.equal(row.attempts, 2);
  assert.equal(calls.length, before + 1);
});
