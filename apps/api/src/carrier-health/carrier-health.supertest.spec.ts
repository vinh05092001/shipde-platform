import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { CarrierCallInput, CarrierCallRecorder } from './carrier-call-recorder';

const tenants: string[] = [];
const route = '/api/v1/carrier-health';
let app: INestApplication;
let db: PrismaService;
let recorder: CarrierCallRecorder;

before(async () => {
  const ciDatabaseUrl =
    process.env.CI === 'true' || process.env.CI === '1'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined;
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() || ciDatabaseUrl;
  if (!url)
    throw new Error(
      '[FAIL_CLOSED] DATABASE_URL must be explicitly injected for health Supertests.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CarrierCallRecorder } = await import('./carrier-call-recorder.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  recorder = app.get(CarrierCallRecorder);
});
after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
  }
});

async function login(
  merchant_id: string,
  role: RoleEnum = 'OWNER',
  extra: { expired?: boolean; custom_role_id?: string; carrier_account_scopes?: string[] } = {}
) {
  const { expired, ...grants } = extra;
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Health test',
      email: randomUUID() + '@example.invalid',
      password_hash: 'unused',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      ...grants,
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
  await db.merchant.create({ data: { id, name: 'Health test', code: id } });
  return { id, owner: await login(id) };
}
async function account(merchant_id: string, environment: string | null = 'sandbox') {
  const row = await db.carrierAccount.create({
    data: {
      merchant_id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: randomUUID(),
      status: 'TESTING',
      environment,
    },
  });
  return row.id;
}
const ago = (minutes: number) => new Date(Date.now() - minutes * 60000);
function call(merchant_id: string, account_id: string, patch: Partial<CarrierCallInput> = {}) {
  const base = { operation: 'TRACKING_POLL', outcome: 'SUCCEEDED', latency_ms: 100 } as const;
  return recorder.record({ merchant_id, account_id, ...base, ...patch });
}
function list(token: string, query = '') {
  return request(app.getHttpServer())
    .get(route + query)
    .set('Authorization', 'Bearer ' + token);
}
type Row = Record<string, unknown> & { carrier_account_id: string };
const byId = (rows: Row[]) => new Map(rows.map((r) => [r.carrier_account_id, r]));

test('AC-CAR-07-01 owner reads availability, error rate, latency and freshness per account', async () => {
  const s = await shop();
  const [healthy, down, idle] = [await account(s.id), await account(s.id), await account(s.id)];
  const legacy = await account(s.id, null);
  for (let i = 1; i <= 10; i++)
    await call(s.id, healthy, { latency_ms: i * 100, occurred_at: ago(i) });
  const oldFailure = ago(30);
  await call(s.id, healthy, { outcome: 'OUTCOME_UNKNOWN', occurred_at: oldFailure });
  for (const outcome of ['OUTCOME_UNKNOWN', 'TEMPORARILY_UNAVAILABLE', 'OUTCOME_UNKNOWN'] as const)
    await call(s.id, down, { outcome, occurred_at: ago(2) });
  await call(s.id, down, { outcome: 'REJECTED', occurred_at: ago(3) });
  await call(s.id, down, { occurred_at: ago(4) });
  await call(s.id, legacy);

  const res = await list(s.owner).expect(200);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.body.meta.window_minutes, 15);
  const rows = byId(res.body.data);
  assert.deepEqual([...rows.keys()].sort(), [healthy, down, idle].sort());
  const h = rows.get(healthy) as Row;
  assert.deepEqual(
    [h.status, h.calls, h.failures, h.error_rate, h.latency_p50_ms, h.latency_p95_ms],
    ['HEALTHY', 10, 0, 0, 500, 1000]
  );
  assert.equal(h.last_failure_at, oldFailure.toISOString());
  const freshness = h.data_freshness_seconds as number;
  assert.ok(freshness >= 59 && freshness < 120, String(freshness));
  const d = rows.get(down) as Row;
  assert.deepEqual([d.status, d.calls, d.failures, d.error_rate], ['DOWN', 5, 3, 0.6]);
  const i = rows.get(idle) as Row;
  assert.deepEqual(
    [i.status, i.calls, i.error_rate, i.last_success_at, i.data_freshness_seconds],
    ['UNKNOWN', 0, null, null, null]
  );
  const text = JSON.stringify(res.body);
  assert.ok(!text.includes('encrypted_credentials') && !text.includes('TRACKING_POLL'));
});

test('AC-CAR-07-02 tenant, account scope and session rules apply to every read', async () => {
  const a = await shop(),
    b = await shop();
  const [mine, other] = [await account(a.id), await account(a.id)];
  await call(a.id, mine);
  await call(a.id, other, { outcome: 'TEMPORARILY_UNAVAILABLE' });
  assert.deepEqual((await list(b.owner).expect(200)).body.data, []);
  const own = await account(b.id);
  assert.deepEqual(
    (await list(b.owner).expect(200)).body.data.map((r: Row) => r.carrier_account_id),
    [own]
  );

  const role = await db.role.create({
    data: {
      merchant_id: a.id,
      name: 'Health delegate ' + randomUUID(),
      permissions: { create: [{ permission: { connect: { code: 'iam:connect_observe_token' } } }] },
    },
  });
  const scoped = { custom_role_id: role.id, carrier_account_scopes: [mine] };
  const delegate = await login(a.id, 'OPS_CSKH', scoped);
  const rows = (await list(delegate).expect(200)).body.data;
  assert.deepEqual(
    rows.map((r: Row) => r.carrier_account_id),
    [mine]
  );
  const empty = await login(a.id, 'OPS_CSKH', { ...scoped, carrier_account_scopes: [] });
  assert.deepEqual((await list(empty).expect(200)).body.data, []);

  const denied = await login(a.id, 'OPS_CSKH');
  const admin = await login(a.id, 'PLATFORM_ADMIN');
  const expired = await login(a.id, 'OWNER', { expired: true });
  for (const [token, status] of [
    [denied, 403],
    [admin, 403],
    [expired, 401],
  ] as const) {
    const res = await list(token).expect(status);
    assert.equal(res.body.data, undefined);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  }
  const invalid = await list(a.owner, '?page_size=0').expect(400);
  assert.equal(invalid.body.error.code, 'VALIDATION_ERROR');
  assert.equal(invalid.body.meta.correlation_id, invalid.headers['x-correlation-id']);
});

test('AC-CAR-07-05 call events are append-only and bound to the owning tenant', async () => {
  const a = await shop(),
    b = await shop();
  const mine = await account(a.id);
  await call(a.id, mine);
  await assert.rejects(call(b.id, mine));
  const where = { merchant_id: a.id, account_id: mine };
  const event = await db.carrierCallEvent.findFirstOrThrow({ where });
  assert.deepEqual(Object.keys(event).sort(), [
    'account_id',
    'id',
    'latency_ms',
    'merchant_id',
    'occurred_at',
    'operation',
    'outcome',
  ]);
  await assert.rejects(
    db.carrierCallEvent.update({ where: { id: event.id }, data: { outcome: 'REJECTED' } })
  );
  assert.equal((await db.carrierCallEvent.findFirstOrThrow({ where })).outcome, 'SUCCEEDED');
  const foreign = { merchant_id: b.id, account_id: mine, operation: 'QUOTE', latency_ms: 1 };
  assert.equal(await recorder.recordBestEffort({ ...foreign, outcome: 'SUCCEEDED' }), false);
  assert.equal(await db.carrierCallEvent.count({ where: { merchant_id: b.id } }), 0);
});
