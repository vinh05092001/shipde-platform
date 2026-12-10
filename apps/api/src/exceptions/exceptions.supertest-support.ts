import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { ExceptionCaseStatusEnum, ExceptionTypeEnum, RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

export const shop = randomUUID();
const other = randomUUID();
export const HOUR = 3600 * 1000;
export let app: NestExpressApplication;
export let db: PrismaService;
export let owner: string;
export let scoped: string;
export let accountant: string;
export let otherOwner: string;
export const cases: Record<string, string> = {};

export async function session(
  merchant: string,
  role: RoleEnum,
  warehouse_scopes: string[] = ['*'],
  store_scopes: string[] = ['*']
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Exception workbox fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes,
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

/** One shipment and one case per key; `ref` is the warehouse reference stored on both. */
export async function exceptionCase(
  merchant: string,
  key: string,
  ref: string | null,
  deadlineHours: number,
  cod: number,
  type: ExceptionTypeEnum = 'DELIVERY_FAIL',
  status: ExceptionCaseStatusEnum = 'OPEN'
) {
  const account = await db.carrierAccount.create({
    data: { merchant_id: merchant, carrier_code: 'GHN', label: key, encrypted_credentials: 'x' },
  });
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: `${key}-${randomUUID()}`,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Fixture',
      recipient_address: 'Fixture',
      created_at: new Date(),
    },
  });
  const tracking_code = `EXC${randomUUID().replaceAll('-', '').toUpperCase()}`;
  const shipment = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account.id,
      tracking_code,
      warehouse_id: ref,
      cod_amount: BigInt(cod),
    },
  });
  const row = await db.exceptionCase.create({
    data: {
      merchant_id: merchant,
      shipment_id: shipment.id,
      tracking_code,
      warehouse_id: ref,
      exception_type: type,
      status,
      deadline_at: new Date(Date.now() + deadlineHours * HOUR),
    },
  });
  cases[key] = row.id;
}

export const workboxGet = (token: string | null, suffix = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/exceptions${suffix}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
export function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.meta.correlation_id, res.headers['x-correlation-id']);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

export function useWorkboxSuite() {
  const previousUrl = process.env.DATABASE_URL;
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
      throw new Error(
        '[FAIL_CLOSED] Exception workbox Supertests require a PostgreSQL DATABASE_URL.'
      );
    process.env.DATABASE_URL = url;
    const { AppModule } = await import('../app.module.js');
    const { PrismaService } = await import('../prisma/prisma.service.js');
    const { RbacService } = await import('../rbac/rbac.service.js');
    const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = fixture.createNestApplication<NestExpressApplication>();
    // Production order (body-parsers.ts): route-scoped readers run before Nest's global JSON parser.
    const { applyBodyParsers } = await import('../body-parsers.js');
    applyBodyParsers(app, 5 * 1024 * 1024);
    await app.init();
    db = app.get(PrismaService);
    await app.get(RbacService).ensurePlatformSeed();
    await db.merchant.createMany({
      data: [shop, other].map((id) => ({ id, code: id, name: 'Exception workbox shop' })),
    });
    const grantedCode = `WH-A-${shop.slice(0, 8)}`;
    const granted = await warehouse(shop, grantedCode);
    const hidden = await warehouse(shop, `WH-B-${shop.slice(0, 8)}`);
    owner = (await session(shop, 'OWNER')).token;
    // WAREHOUSE holds shipment:track_exceptions; this user is granted the first warehouse only.
    scoped = (await session(shop, 'WAREHOUSE', [granted])).token;
    // ACCOUNTANT does not hold shipment:track_exceptions.
    accountant = (await session(shop, 'ACCOUNTANT')).token;
    otherOwner = (await session(other, 'OWNER')).token;
    await exceptionCase(shop, 'overdue', granted, -2, 100000);
    await exceptionCase(shop, 'unplaced', null, 1, 0);
    await exceptionCase(shop, 'soonHighCod', granted, 2, 900000);
    await exceptionCase(shop, 'soonLowCod', grantedCode, 2, 50000, 'PICKUP_DELAY');
    await exceptionCase(shop, 'later', hidden, 48, 0);
    await exceptionCase(shop, 'rescued', granted, -5, 0, 'DELIVERY_FAIL', 'RESCUED');
    await exceptionCase(other, 'foreign', null, -10, 999999);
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
}
