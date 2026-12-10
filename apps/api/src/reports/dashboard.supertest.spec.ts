import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { RoleDashboardResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const DAY = 24 * 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let noOrders: string;
let otherOwner: string;

async function session(
  merchant: string,
  role: RoleEnum,
  warehouse_scopes: string[] = ['*'],
  custom_role_id?: string
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Dashboard fixture',
      password_hash: 'fixture',
      role,
      custom_role_id,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: merchant, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: merchant, token });
  return { token, sid };
}

async function warehouse(merchant: string, code: string) {
  const row = await db.warehouse.create({
    data: {
      merchant_id: merchant,
      code,
      name: code,
      contact_name: 'Fixture',
      contact_phone: '0',
      address_line: 'Fixture',
      district: 'Fixture',
      city: 'Fixture',
      address_json: {},
    },
  });
  return row.id;
}

/**
 * A source order stored at `ref` (a warehouse id or code, or none), created `daysAgo` days and one
 * minute ago (so app and database clocks agree it is in the past); a negative value is the future.
 * Never earlier than that business day's 00:00 in Ho Chi Minh City, so a run just after midnight
 * still puts a "today" order in today (review round 2).
 */
const VN = 7 * 3600 * 1000;
async function order(merchant: string, ref: string | null, daysAgo = 0) {
  await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `DASH-${randomUUID()}`,
      warehouse_id: ref,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(
        Math.max(
          Date.now() - daysAgo * DAY - 60_000,
          Math.floor((Date.now() + VN) / DAY) * DAY - VN - daysAgo * DAY + 1
        )
      ),
    },
  });
}

const read = (token: string | null) => {
  const req = request(app.getHttpServer())
    .get('/api/v1/reports/dashboard')
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const data = (res: request.Response) => (res.body as RoleDashboardResponse).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !url ||
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Dashboard Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  // Production order (body-parsers.ts): route-scoped guards run before Nest's global JSON parser.
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Dashboard shop' })),
  });
  const grantedCode = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  // WAREHOUSE holds order:view; this user is granted the first warehouse only.
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  const role = await db.role.create({
    data: {
      merchant_id: shop,
      name: `Dashboard no orders ${shop.slice(0, 8)}`,
      permissions: { create: [{ permission: { connect: { code: 'iam:manage_users' } } }] },
    },
  });
  noOrders = (await session(shop, 'OPS_CSKH', ['*'], role.id)).token;
  otherOwner = (await session(other, 'OWNER')).token;
  // Today: granted by id, granted by code, the hidden warehouse and no origin at all.
  await order(shop, granted);
  await order(shop, grantedCode);
  await order(shop, hidden);
  await order(shop, null);
  // Three days ago counts in the 7-day window only; ten days ago in neither.
  await order(shop, granted, 3);
  await order(shop, granted, 10);
  // Review round 1: a timestamp after the evaluation instant (clock skew) is never counted.
  await order(shop, granted, -1 / 24);
  await order(other, null);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-DASH-01-01 the owner counts every order of the shop created today and this week', async () => {
  const res = await read(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const body = res.body as RoleDashboardResponse;
  assert.equal(body.meta.correlation_id, res.headers['x-correlation-id']);
  const evaluated = Date.parse(body.meta.evaluated_at);
  assert.ok(evaluated > 0);
  const vnDate = new Date(evaluated + 7 * 3600 * 1000).toISOString().slice(0, 10);
  assert.deepEqual(body.data, {
    business_date: vnDate,
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'SHOP',
    orders: { created_today: 4, created_last_7_days: 5, created_by_day: [0, 0, 0, 1, 0, 0, 4] },
    // A2 (D7): the Owner holds both section reads; this shop has no case or return.
    exceptions: { open: 0, overdue: 0, due_soon: 0, opened_today: 0 },
    returns: { expected: 0, received_today: 0 },
  });
});

test('AC-DASH-01-02 a warehouse grant counts only orders it may read; shops never mix', async () => {
  const view = data(await read(scoped));
  assert.equal(view.scope, 'GRANTED');
  assert.deepEqual(view.orders, {
    created_today: 2,
    created_last_7_days: 3,
    created_by_day: [0, 0, 0, 1, 0, 0, 2],
  });
  const foreign = data(await read(otherOwner));
  assert.deepEqual(foreign.orders, {
    created_today: 1,
    created_last_7_days: 1,
    created_by_day: [0, 0, 0, 0, 0, 0, 1],
  });
});

test('AC-DASH-01-03 no session, no order:view, a body or a revoked session are refused', async () => {
  denied(await read(null), 401, 'UNAUTHENTICATED');
  denied(await read(noOrders), 403, 'FORBIDDEN');
  const withBody = await read(owner).set('Content-Type', 'application/json').send('{"x":');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const ended = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { id: ended.sid, merchant_id: shop },
    data: { is_revoked: true, revoked_at: new Date(), status: 'REVOKED' },
  });
  const res = await read(ended.token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
