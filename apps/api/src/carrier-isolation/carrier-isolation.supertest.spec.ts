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
import type { CarrierIsolationService } from './carrier-isolation.service';

const tenants: string[] = [];
const route = '/api/v1/carrier-isolation/circuits';
const previousUrl = process.env.DATABASE_URL;
let app: INestApplication;
let db: PrismaService;
let isolation: CarrierIsolationService;

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  if (!url || !URL.canParse(url))
    throw new Error('[FAIL_CLOSED] Isolation Supertests require a valid DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const { CarrierIsolationService } = await import('./carrier-isolation.service.js');
  const module = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = module.createNestApplication();
  await app.init();
  await app.get(RbacService).ensurePlatformSeed();
  db = app.get(PrismaService);
  isolation = app.get(CarrierIsolationService);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: tenants } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

async function login(merchant_id: string, role: RoleEnum = 'OWNER') {
  const user = await db.user.create({
    data: {
      merchant_id,
      role,
      status: 'active',
      full_name: 'Isolation test',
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
      expires_at: new Date(Date.now() + 3600000),
      session_token_hash: createHash('sha256').update(token).digest('hex'),
    },
  });
  return token;
}

async function shop() {
  const id = randomUUID();
  tenants.push(id);
  await db.merchant.create({ data: { id, name: 'Isolation test', code: id } });
  const accounts = [];
  for (const label of ['first', 'second']) {
    const row = await db.carrierAccount.create({
      data: {
        merchant_id: id,
        carrier_code: 'GHN',
        label,
        encrypted_credentials: 'unused',
        environment: 'sandbox',
      },
    });
    accounts.push(row.id);
  }
  return { id, owner: await login(id), accounts };
}

async function trip(merchantId: string, accountId: string) {
  const key = { merchantId, accountId, capability: 'quote' };
  for (let i = 0; i < 5; i++) {
    await assert.rejects(isolation.run(key, () => Promise.reject(new Error('provider 502'))));
  }
}

function read(token?: string, query = '') {
  const req = request(app.getHttpServer()).get(route + query);
  return token ? req.set('Authorization', 'Bearer ' + token) : req;
}

type Row = { carrier_account_id: string; state: string; circuits: { state: string }[] };

test('AC-CAR-08-05 the owner sees one account open while the other account stays closed', async () => {
  const s = await shop();
  await trip(s.id, s.accounts[0]);
  const res = await read(s.owner).expect(200);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  const rows: Row[] = res.body.data;
  const byId = new Map(rows.map((r) => [r.carrier_account_id, r]));
  assert.equal(byId.get(s.accounts[0])?.state, 'OPEN');
  assert.equal(byId.get(s.accounts[0])?.circuits[0].state, 'OPEN');
  assert.deepEqual(byId.get(s.accounts[1]), {
    carrier_account_id: s.accounts[1],
    carrier_code: 'GHN',
    state: 'CLOSED',
    circuits: [],
  });
  assert.equal(
    await isolation.run(
      { merchantId: s.id, accountId: s.accounts[1], capability: 'quote' },
      async () => 'ok'
    ),
    'ok'
  );
});

test('AC-CAR-08-06 another shop, a missing session, a role without the grant and bad paging are refused', async () => {
  const a = await shop(),
    b = await shop();
  await trip(a.id, a.accounts[0]);
  // B's session never sees A's accounts or circuits, and B's own trip on A's ID does not leak.
  await trip(b.id, a.accounts[1]);
  const foreign: Row[] = (await read(b.owner).expect(200)).body.data;
  assert.deepEqual(foreign.map((r) => r.carrier_account_id).sort(), [...b.accounts].sort());
  assert.ok(foreign.every((r) => r.state === 'CLOSED'));
  const own: Row[] = (await read(a.owner).expect(200)).body.data;
  assert.equal(own.find((r) => r.carrier_account_id === a.accounts[1])?.state, 'CLOSED');
  const cskh = await login(b.id, 'OPS_CSKH');
  for (const [token, status, code, query] of [
    [undefined, 401, 'UNAUTHENTICATED', ''],
    [cskh, 403, 'FORBIDDEN', ''],
    [a.owner, 400, 'VALIDATION_ERROR', '?page_size=0'],
  ] as const) {
    const res = await read(token, query).expect(status);
    assert.equal(res.body.error.code, code);
    assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
    assert.equal(res.body.data, undefined);
  }
});
