import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from './token.util';
import { assertWithinLimit } from './shop-limits';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * FEAT-ADM-06 D5 over HTTP and PostgreSQL: limits set through the admin API block only new
 * additions (create, invite, reactivate) with 409 SHOP_LIMIT_REACHED, never existing rows, and
 * never another shop. Carrier accounts are covered by carrier-account-limit.unit.spec.ts: a connect
 * needs a live verification consumer before the limit is reached.
 */
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let otherOwner: string;
let admin: string;

async function session(merchant: string | null, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Limit fixture',
      email: `limit-${randomUUID()}@shipde.test`,
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant ?? undefined, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  await db.deviceSession.create({
    data: {
      id: sid,
      user_id: user.id,
      merchant_id: merchant,
      device_id: 'limit-fixture',
      session_token_hash: createHash('sha256').update(token).digest('hex'),
      expires_at: new Date(Date.now() + 3600000),
      ...(merchant === null && role === 'PLATFORM_ADMIN'
        ? { auth_assurance: 'MFA', mfa_verified_at: new Date() }
        : {}),
    },
  });
  return token;
}

const http = () => request(app.getHttpServer());
const as = (token: string) => ({ Authorization: `Bearer ${token}` });

function setLimits(version: number, limits: Partial<Record<string, number | null>>, id = shop) {
  return http()
    .put(`/api/v1/admin/shops/${id}/limits`)
    .set(as(admin))
    .send({
      expected_version: version,
      reason: 'PLATFORM_REVIEW',
      note: 'test',
      limits: {
        max_active_users: null,
        max_warehouses: null,
        max_branches: null,
        max_carrier_accounts: null,
        ...limits,
      },
    });
}

let seq = 0;
const branch = (token: string) =>
  http()
    .post('/api/v1/branches')
    .set(as(token))
    .send({ name: `Chi nhánh ${++seq}`, code: `LIM-${seq}-${shop.slice(0, 4)}` });

const warehouse = (token: string) =>
  http()
    .post('/api/v1/warehouses')
    .set(as(token))
    .send({
      name: `Kho ${++seq}`,
      code: `WH-LIM-${seq}`,
      contact_name: 'Nguyễn Văn Kho',
      contact_phone: '0901234567',
      address_line: '128 Đường Trường Chinh, P.12',
      ward: 'Phường 12',
      district: 'Quận Tân Bình',
      city: 'TP. Hồ Chí Minh',
    });

const invite = (token: string) =>
  http()
    .post('/api/v1/invitations')
    .set(as(token))
    .send({ email: `seat-${++seq}-${randomUUID()}@shipde.test`, role: 'ACCOUNTANT' });

function reached(res: request.Response, key: string, current: number, limit: number) {
  assert.equal(res.status, 409, res.text);
  assert.equal(res.body.error.code, 'SHOP_LIMIT_REACHED');
  assert.deepEqual(
    [res.body.error.limit_key, res.body.error.current, res.body.error.limit],
    [key, current, limit]
  );
}

before(async () => {
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!url || !parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error('[FAIL_CLOSED] Shop limit Supertests require a PostgreSQL URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(VERIFICATION_ADAPTER)
    .useValue({ sendVerification: async () => ({ success: true, messageId: 'limit-test' }) })
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  // The per-IP invitation dispatch quota (Redis) is not under test here; seats are.
  const { RateLimitService } = await import('./rate-limit.service.js');
  app.get(RateLimitService).checkInvitationDispatchLimit = async () => ({
    allowed: true,
    reservation: { attempts: [] },
  });
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Limit shop' })),
  });
  owner = await session(shop, 'OWNER');
  otherOwner = await session(other, 'OWNER');
  admin = await session(null, 'PLATFORM_ADMIN');
});

after(async () => {
  try {
    if (db) {
      await db.invitation.deleteMany({ where: { merchant_id: { in: [shop, other] } } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('D5 the admin reads unlimited defaults with usage, then sets limits with a version', async () => {
  const res = await http().get(`/api/v1/admin/shops/${shop}/limits`).set(as(admin));
  assert.equal(res.status, 200, res.text);
  assert.equal(res.body.data.version, 0);
  assert.deepEqual(res.body.data.limits, {
    max_active_users: null,
    max_warehouses: null,
    max_branches: null,
    max_carrier_accounts: null,
  });
  assert.equal(res.body.data.usage.max_active_users, 1);
  assert.equal((await http().get(`/api/v1/admin/shops/${shop}/limits`).set(as(owner))).status, 403);
  const set = await setLimits(0, { max_active_users: 2, max_warehouses: 1, max_branches: 2 });
  assert.equal(set.status, 200, set.text);
  assert.equal(set.body.data.version, 1);
  assert.equal((await setLimits(0, {})).status, 409);
  const audit = await db.auditLog.findFirst({
    where: { action: 'shop.limits_changed', entity_id: shop },
  });
  assert.equal(audit?.reason, 'PLATFORM_REVIEW');
});

test('D5 creates past a limit are 409 with usage; another shop is unaffected', async () => {
  assert.equal((await warehouse(owner)).status, 201);
  reached(await warehouse(owner), 'max_warehouses', 1, 1);
  assert.equal((await warehouse(otherOwner)).status, 201);
  assert.equal((await branch(owner)).status, 201);
  assert.equal((await branch(owner)).status, 201);
  reached(await branch(owner), 'max_branches', 2, 2);
  assert.equal((await branch(otherOwner)).status, 201);
  assert.equal(await db.branch.count({ where: { merchant_id: shop } }), 2);
});

test('D5 a pending invitation takes a seat', async () => {
  assert.equal((await invite(owner)).status, 201);
  reached(await invite(owner), 'max_active_users', 2, 2);
  assert.equal(await db.invitation.count({ where: { merchant_id: shop, status: 'PENDING' } }), 1);
});

test('D5 lowering below usage keeps every row and blocks only the next addition', async () => {
  const lowered = await setLimits(1, { max_active_users: 2, max_warehouses: 1, max_branches: 0 });
  assert.equal(lowered.status, 200, lowered.text);
  assert.equal(lowered.body.data.usage.max_branches, 2);
  assert.equal(await db.branch.count({ where: { merchant_id: shop, status: 'ACTIVE' } }), 2);
  reached(await branch(owner), 'max_branches', 2, 0);
  const [row] = await db.branch.findMany({
    where: { merchant_id: shop, is_default: false },
    take: 1,
  });
  const off = await http().post(`/api/v1/branches/${row.id}/deactivate`).set(as(owner));
  assert.equal(off.status, 200, off.text);
  reached(
    await http().post(`/api/v1/branches/${row.id}/activate`).set(as(owner)),
    'max_branches',
    1,
    0
  );
});

test('D5 null is unlimited again', async () => {
  assert.equal((await setLimits(2, {})).status, 200);
  assert.equal((await branch(owner)).status, 201);
  assert.equal((await warehouse(owner)).status, 201);
  assert.equal((await invite(owner)).status, 201);
});

test('a repeatable-read writer with an unlimited snapshot cannot miss the first configured cap', async () => {
  await assert.rejects(
    db.$transaction(
      async (tx) => {
        assert.equal(await tx.shopLimit.findUnique({ where: { merchant_id: other } }), null);
        const configured = await setLimits(0, { max_branches: 0 }, other);
        assert.equal(configured.status, 200, configured.body.error?.code);
        await assertWithinLimit(tx, other, 'max_branches');
      },
      { isolationLevel: 'RepeatableRead' }
    ),
    /could not serialize access|write conflict/i
  );
});
