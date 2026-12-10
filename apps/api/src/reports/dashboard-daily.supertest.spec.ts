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

const VN = 7 * 3600 * 1000;

/** A source order stored at `ref`, created at the exact instant `at` (ms since the epoch). */
async function stamped(merchant: string, ref: string | null, at: number) {
  await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `DASH-D-${randomUUID()}`,
      warehouse_id: ref,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(at),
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Dashboard daily shop' })),
  });
  const grantedCode = `WH-D-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, grantedCode);
  const hidden = await warehouse(shop, `WH-E-${shop.slice(0, 8)}`);
  owner = (await session(shop, 'OWNER')).token;
  scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
  const todayStart = Math.floor((Date.now() + VN) / DAY) * DAY - VN;
  // Exactly 00:00 today, and one millisecond before it (yesterday).
  await stamped(shop, granted, todayStart);
  await stamped(shop, granted, todayStart - 1);
  // Exactly 00:00 six days ago (the oldest bar), and one millisecond earlier (outside the week).
  await stamped(shop, granted, todayStart - 6 * DAY);
  await stamped(shop, granted, todayStart - 6 * DAY - 1);
  // Two days ago at noon, one in a hidden warehouse.
  await stamped(shop, granted, todayStart - 2 * DAY + 12 * 3600 * 1000);
  await stamped(shop, hidden, todayStart - 2 * DAY + 12 * 3600 * 1000);
  // Another shop's order is never counted.
  await stamped(other, null, todayStart - DAY + 1);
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

test('D21 created_by_day splits the week per Ho Chi Minh day at the exact midnight', async () => {
  const res = await read(owner);
  assert.equal(res.status, 200);
  const { orders } = data(res);
  assert.deepEqual(orders.created_by_day, [1, 0, 0, 0, 2, 1, 1]);
  assert.equal(orders.created_by_day[6], orders.created_today);
  assert.equal(
    orders.created_by_day.reduce((sum, n) => sum + n, 0),
    orders.created_last_7_days
  );
});

test('D21 each day counts only orders the warehouse grant may read', async () => {
  const { orders, scope } = data(await read(scoped));
  assert.equal(scope, 'GRANTED');
  assert.deepEqual(orders, {
    created_today: 1,
    created_last_7_days: 4,
    created_by_day: [1, 0, 0, 0, 1, 1, 1],
  });
});
