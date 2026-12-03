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
import type { VerificationQueue } from './verification-queue';

const tenants: string[] = [];
const captured: unknown[][] = [];
const vault = new CarrierVault(randomBytes(32));
const route = '/api/v1/carrier-accounts';
type Commit = (...args: unknown[]) => Promise<unknown>;
let app: INestApplication;
let db: PrismaService;
let queue: VerificationQueue;

async function boot() {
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
  const { VerificationQueue, CAN_SERVICE_TEST } = await import('./verification-queue.js');
  const module = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(CarrierVault)
    .useValue(vault)
    .overrideProvider(CAN_SERVICE_TEST)
    .useValue((_carrier: string, env: string) => env === 'sandbox')
    .compile();
  app = module.createNestApplication();
  const capture = (...args: unknown[]) => {
    captured.push(args);
  };
  app.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture });
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  queue = app.get(VerificationQueue);
}

before(boot);
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER', expired = false) {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Carrier test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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
  await db.merchant.create({ data: { id, name: 'Carrier test', code: id } });
  return { id, owner: await login(id) };
}
function input(shop_id: string, alias = randomUUID() as string) {
  return {
    carrier_code: 'GHN',
    alias,
    permission_profile: 'OBSERVE',
    environment: 'sandbox',
    scope: { shop_id, warehouse_id: null as string | null },
    external_account_ref: '12345',
    credential: { token: randomBytes(32).toString('hex') },
  };
}
function post(token: string, body: unknown, key = randomUUID() as string) {
  return request(app.getHttpServer())
    .post(route)
    .set('Authorization', 'Bearer ' + token)
    .set('Idempotency-Key', key)
    .send(body as object);
}
function list(token: string) {
  return request(app.getHttpServer())
    .get(route)
    .set('Authorization', 'Bearer ' + token);
}
async function counts(merchant_id: string) {
  const where = { merchant_id };
  return Promise.all([
    db.carrierAccount.count({ where }),
    db.carrierCredentialVersion.count({ where }),
    db.carrierTestRequest.count({ where }),
  ]);
}

test('AC-CAR-02-01 two GHN aliases survive restart with separate versions and durable pending requests', async () => {
  const s = await shop();
  const warehouse = await db.warehouse.create({
    data: {
      merchant_id: s.id,
      code: 'WH',
      name: 'Warehouse',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const inputs = [input(s.id), input(s.id)];
  inputs[1].scope.warehouse_id = warehouse.id;
  const ids = [];
  for (const body of inputs) {
    const { data } = (await post(s.owner, body).expect(202)).body;
    ids.push(data.resource_id);
    assert.equal(data.status, 'PENDING');
    // The controlled consumer reads the same durable, secret-free envelope CAR-04 will receive.
    const job = await db.carrierTestRequest.findFirstOrThrow({
      where: { merchant_id: s.id, id: data.command_id },
      select: { account_id: true, version: true, status: true },
    });
    assert.deepEqual(job, { account_id: data.resource_id, version: 1, status: 'PENDING' });
  }
  await app.close();
  await boot();
  const rows = (await list(s.owner).expect(200)).body.data;
  assert.deepEqual(rows.map((r: { id: string }) => r.id).sort(), ids.sort());
  for (const body of inputs) {
    const row = rows.find((r: { alias: string }) => r.alias === body.alias);
    assert.deepEqual(row.scope, body.scope);
    assert.equal(row.status, 'TESTING');
  }
  assert.deepEqual(await counts(s.id), [2, 2, 2]);
});

test('AC-CAR-02-02 cross-shop targets, metadata audience and expired sessions', async () => {
  const a = await shop(),
    b = await shop();
  await post(a.owner, input(a.id)).expect(202);
  assert.deepEqual((await list(b.owner).expect(200)).body.data, []);
  await post(b.owner, input(a.id)).expect(403);
  const denied = await login(b.id, 'OPS_CSKH');
  const admin = await login(b.id, 'PLATFORM_ADMIN');
  const expired = await login(b.id, 'OWNER', true);
  for (const [token, status] of [
    [denied, 403],
    [admin, 403],
    [expired, 401],
  ] as const) {
    const res = await list(token).expect(status);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    await post(token, input(b.id)).expect(status);
  }
  assert.deepEqual(await counts(b.id), [0, 0, 0]);
});

test('AC-CAR-02-03 secret round trip, whitelisted outputs and denial audit', async () => {
  const s = await shop(),
    body = input(s.id);
  const start = captured.length;
  const ok = await post(s.owner, body).expect(202);
  const invalid = await post(s.owner, { ...body, external_account_ref: '' }).expect(400);
  const denied = await post(await login(s.id, 'OPS_CSKH'), body).expect(403);
  const rows = await list(s.owner).expect(200);
  const where = { merchant_id: s.id };
  const account = await db.carrierAccount.findFirstOrThrow({ where });
  const version = await db.carrierCredentialVersion.findFirstOrThrow({ where });
  assert.equal(account.encrypted_credentials, version.id);
  assert.ok(
    vault.open({ ...where, account_id: account.id, version_id: version.id }, version.ciphertext) ===
      body.credential.token
  );
  const audit = await db.auditLog.findMany({ where: { ...where, entity_type: 'carrier_account' } });
  assert.deepEqual(audit.map((r) => r.action).sort(), [
    'carrier.connect.accepted',
    'carrier.connect.denied',
  ]);
  assert.ok(audit.every((r) => r.user_id && r.new_value && r.created_at));
  const jobs = await db.carrierTestRequest.findMany({ where });
  const publicSinks = JSON.stringify([
    ok.body,
    invalid.body,
    denied.body,
    rows.body,
    audit,
    jobs,
    captured.slice(start),
  ]);
  assert.ok(!publicSinks.includes(version.id));
  assert.ok(
    !JSON.stringify([account, version, publicSinks]).includes(body.credential.token.slice(-12))
  );
});

test('AC-CAR-02-04 alias race, lost acknowledgement and conflicting key reuse', async () => {
  const a = await shop(),
    b = await shop(),
    body = input(a.id);
  const keys = [randomUUID(), randomUUID()];
  const responses = await Promise.all(keys.map((key) => post(a.owner, body, key)));
  assert.deepEqual(responses.map((r) => r.status).sort(), [202, 409]);
  const winner = responses.findIndex((r) => r.status === 202);
  const replay = await post(a.owner, body, keys[winner]).expect(202);
  assert.deepEqual(replay.body.data, responses[winner].body.data);
  await post(a.owner, { ...body, credential: input(a.id).credential }, keys[winner]).expect(409);
  assert.deepEqual(await counts(a.id), [1, 1, 1]);
  await post(b.owner, input(b.id, body.alias), keys[winner]).expect(202);
});

test('AC-CAR-02-05 local failures roll back and the same command recovers after restart', async (t) => {
  const s = await shop(),
    body = input(s.id),
    key = randomUUID();
  await post(s.owner, { ...body, environment: 'production' }, key).expect(503);
  const realEnqueue = queue.enqueue.bind(queue);
  for (const fault of ['vault', 'database', 'queue']) {
    const spy =
      fault === 'vault'
        ? t.mock.method(vault, 'seal', () => {
            throw Error('vault unavailable');
          })
        : t.mock.method(queue, 'enqueue', async (...args: Parameters<typeof queue.enqueue>) => {
            await realEnqueue(...args);
            if (fault === 'database') await realEnqueue(...args); // real unique constraint failure
            throw Error('queue unavailable');
          });
    try {
      const failed = await post(s.owner, body, key).expect(503);
      assert.ok(failed.headers['x-correlation-id'] && failed.body.error.next_action);
      assert.equal(failed.body.meta.correlation_id, failed.headers['x-correlation-id']);
      assert.deepEqual(await counts(s.id), [0, 0, 0]);
      const accepted = { merchant_id: s.id, action: 'carrier.connect.accepted' };
      assert.equal(await db.auditLog.count({ where: accepted }), 0);
    } finally {
      spy.mock.restore();
    }
  }
  await app.close();
  await boot();
  // Lost acknowledgement: the transaction commits, then the caller sees a failure.
  const { CarrierAccountsService, OUTCOME_UNKNOWN } = await import('./carrier-accounts.service.js');
  const svc = app.get(CarrierAccountsService) as unknown as { db: PrismaService };
  const real = svc.db;
  const commit: Commit = (...args) => (real.$transaction as Commit).apply(real, args);
  const lostAck: Commit = async (...args) => {
    await commit(...args);
    throw Error('acknowledgement lost');
  };
  svc.db = new Proxy(real, { get: (o, p) => (p === '$transaction' ? lostAck : Reflect.get(o, p)) });
  const unknown = await post(s.owner, body, key).expect(503);
  svc.db = real;
  assert.equal(unknown.body.error.message, OUTCOME_UNKNOWN);
  const { data } = (await post(s.owner, body, key).expect(202)).body;
  const where = { merchant_id: s.id };
  assert.equal(data.resource_id, (await db.carrierAccount.findFirstOrThrow({ where })).id);
  assert.deepEqual(await counts(s.id), [1, 1, 1]);
});
