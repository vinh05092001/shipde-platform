import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { RoleDashboardResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const HOUR = 3600 * 1000;
let app: NestExpressApplication;
let db: PrismaService;
const tokens: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Dashboard sections fixture',
      password_hash: 'fixture',
      role,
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
  return token;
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

/** A shipment of `merchant` stored at `ref` (warehouse id, code or none) in `status`. */
async function shipment(merchant: string, ref: string | null, status: ShipmentStatusEnum) {
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: merchant,
      carrier_code: 'GHN',
      label: `dash-${randomUUID()}`,
      encrypted_credentials: 'x',
    },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `DASH2-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0912345678',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      // Thirty days earlier, so the A1 order counts of these shops stay out of today's window.
      created_at: new Date(Date.now() - 30 * 24 * HOUR),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code: `DSH${randomUUID().replaceAll('-', '').toUpperCase()}`,
      warehouse_id: ref,
      current_status: status,
    },
  });
  return row;
}

/** An exception case on a fresh shipment at `ref`, due `dueHours` from now (negative: overdue). */
async function exceptionCase(
  merchant: string,
  ref: string | null,
  status: ExceptionCaseStatusEnum,
  dueHours: number
) {
  const s = await shipment(merchant, ref, 'OUT_FOR_DELIVERY');
  await db.exceptionCase.create({
    data: {
      merchant_id: merchant,
      shipment_id: s.id,
      tracking_code: s.tracking_code,
      warehouse_id: ref,
      exception_type: 'DELIVERY_FAIL',
      status,
      deadline_at: new Date(Date.now() + dueHours * HOUR),
    },
  });
}

async function returned(merchant: string, ref: string | null, receivedAt: Date | null) {
  const s = await shipment(merchant, ref, 'RETURNED');
  await db.returnRecord.create({
    data: {
      merchant_id: merchant,
      shipment_id: s.id,
      tracking_code: s.tracking_code,
      received_at: receivedAt,
    },
  });
}

/** A minute ago, but never before 00:00 of today's Ho Chi Minh business day. */
const VN = 7 * HOUR;
const DAY = 24 * HOUR;
const earlierToday = () =>
  new Date(Math.max(Date.now() - 60_000, Math.floor((Date.now() + VN) / DAY) * DAY - VN + 1));

const read = async (token: string) => {
  const res = await request(app.getHttpServer())
    .get('/api/v1/reports/dashboard')
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
  assert.equal(res.status, 200);
  return (res.body as RoleDashboardResponse).data;
};

before(async () => {
  // Same database rule as the A1 suite: DATABASE_URL, or the CI runner's own database only.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!url || !parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || !parsed.hostname)
    throw new Error(
      '[FAIL_CLOSED] Dashboard section Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Dashboard sections shop' })),
  });
  const code = `WH-A-${shop.slice(0, 8)}`;
  const granted = await warehouse(shop, code);
  const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
  tokens.owner = await session(shop, 'OWNER');
  // WAREHOUSE holds order:view, shipment:track_exceptions and shipment:receive_return.
  tokens.scoped = await session(shop, 'WAREHOUSE', [granted]);
  // OPS_CSKH holds shipment:track_exceptions only; ACCOUNTANT holds neither section read.
  tokens.ops = await session(shop, 'OPS_CSKH');
  tokens.accountant = await session(shop, 'ACCOUNTANT');
  tokens.otherOwner = await session(other, 'OWNER');
  await exceptionCase(shop, granted, 'OPEN', -1); // overdue
  await exceptionCase(shop, code, 'ASSIGNED', 2); // due soon, by the warehouse code
  await exceptionCase(shop, granted, 'CONTACTING', 30); // on track
  await exceptionCase(shop, granted, 'RESCUED', -3); // closed
  await exceptionCase(shop, hidden, 'OPEN', -1); // overdue, ungranted warehouse
  await exceptionCase(shop, null, 'OPEN', 30); // no origin: tenant-wide only
  await exceptionCase(other, null, 'OPEN', -1);
  await shipment(shop, granted, 'RETURNING'); // expected
  await returned(shop, code, null); // expected, record not yet received
  await returned(shop, granted, earlierToday()); // received today
  await returned(shop, hidden, earlierToday()); // received today, ungranted
  await shipment(shop, null, 'RETURNING'); // expected, tenant-wide only
  await returned(shop, granted, new Date(Date.now() - 3 * 24 * HOUR)); // received earlier
  await shipment(other, null, 'RETURNING');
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

test('AC-DASH-01-04 the owner sees the shop exception and return counts; shops never mix', async () => {
  const view = await read(tokens.owner);
  assert.deepEqual(view.exceptions, { open: 5, overdue: 2, due_soon: 1, opened_today: 6 });
  assert.deepEqual(view.returns, { expected: 3, received_today: 2 });
  const foreign = await read(tokens.otherOwner);
  assert.deepEqual(foreign.exceptions, { open: 1, overdue: 1, due_soon: 0, opened_today: 1 });
  assert.deepEqual(foreign.returns, { expected: 1, received_today: 0 });
});

test('AC-DASH-01-05 a warehouse grant counts only its own cases and returns', async () => {
  const view = await read(tokens.scoped);
  assert.deepEqual(view.exceptions, { open: 3, overdue: 1, due_soon: 1, opened_today: 4 });
  assert.deepEqual(view.returns, { expected: 2, received_today: 1 });
});

test('AC-DASH-01-06 a section whose read the role lacks is null, the rest unchanged', async () => {
  const ops = await read(tokens.ops);
  // Ops/CSKH has '*' grants but is not tenant-wide, so the case naming no warehouse is not counted.
  assert.equal(ops.scope, 'GRANTED');
  assert.deepEqual(ops.exceptions, { open: 4, overdue: 2, due_soon: 1, opened_today: 5 });
  assert.equal(ops.returns, null);
  const accountant = await read(tokens.accountant);
  assert.equal(accountant.exceptions, null);
  assert.equal(accountant.returns, null);
  assert.deepEqual(accountant.orders, {
    created_today: 0,
    created_last_7_days: 0,
    created_by_day: [0, 0, 0, 0, 0, 0, 0],
  });
});
