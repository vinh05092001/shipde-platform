import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementBatch, SettlementBatchListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

/** FEAT-BAT-01 A2: waybill count on registration, period totals and the grant-scoped batch list. */
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scopedAccountant: string;
let otherOwner: string;
let period: string;
let emptyPeriod: string;

async function session(merchant: string, role: RoleEnum, carrierScopes: string[] = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Settlement totals fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: carrierScopes,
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
  return { token, userId: user.id };
}

const account = async (merchant: string) =>
  (
    await db.carrierAccount.create({
      data: {
        merchant_id: merchant,
        carrier_code: 'GHN',
        label: `GHN ${randomUUID()}`,
        encrypted_credentials: 'fixture',
      },
    })
  ).id;

async function openPeriod(merchant: string, carrier_account_id: string, created_by: string) {
  const row = await db.auditPeriod.create({
    data: {
      merchant_id: merchant,
      carrier_account_id,
      period_start: new Date('2026-11-01T00:00:00Z'),
      period_end: new Date('2026-11-15T00:00:00Z'),
      created_by,
    },
  });
  return row.id;
}

const base = (p: string) => `/api/v1/audit-periods/${p}/settlement-batches`;
const register = (token: string, p: string, body: object) =>
  request(app.getHttpServer())
    .post(base(p))
    .set('Authorization', `Bearer ${token}`)
    .set('x-correlation-id', randomUUID())
    .send(body);
const get = (token: string, path: string) =>
  request(app.getHttpServer()).get(path).set('Authorization', `Bearer ${token}`);

before(async () => {
  // Same fail-closed database selection as the FEAT-BAT-02 suite.
  const url =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^postgres(ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error(
      '[FAIL_CLOSED] Settlement totals Supertests require a PostgreSQL DATABASE_URL.'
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Settlement totals shop' })),
  });
  const o = await session(shop, 'OWNER');
  owner = o.token;
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  const [mine, second] = [await account(shop), await account(shop)];
  scopedAccountant = (await session(shop, 'ACCOUNTANT', [second])).token;
  period = await openPeriod(shop, mine, o.userId);
  emptyPeriod = await openPeriod(shop, second, o.userId);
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

test('AC-BAT-01-07 a batch stores the stated waybill count, null when absent; bad counts are 400', async () => {
  const counted = await register(accountant, period, {
    external_batch_ref: 'GHN-T1',
    carrier_reported_amount_vnd: 2_000_000,
    carrier_reported_waybill_count: 40,
  });
  assert.equal(counted.status, 201);
  assert.equal((counted.body.data as SettlementBatch).carrier_reported_waybill_count, 40);
  const unstated = await register(owner, period, {
    external_batch_ref: 'GHN-T2',
    carrier_reported_amount_vnd: 500_000,
  });
  assert.equal(unstated.status, 201);
  assert.equal((unstated.body.data as SettlementBatch).carrier_reported_waybill_count, null);
  for (const bad of [-1, 2.5, '7', 1_000_001]) {
    const res = await register(owner, period, {
      external_batch_ref: `GHN-BAD-${String(bad).replace(/\W/g, '')}`,
      carrier_reported_amount_vnd: 1,
      carrier_reported_waybill_count: bad,
    });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.fields[0].field, 'carrier_reported_waybill_count');
  }
  assert.equal(await db.settlementBatch.count({ where: { merchant_id: shop } }), 2);
});

test('AC-BAT-01-08 every page carries the totals of the whole period; an empty period is zero', async () => {
  const [b1] = (await get(owner, base(period))).body.data as SettlementBatch[];
  await request(app.getHttpServer())
    .post(`${base(period)}/${b1.id}/bank-match`)
    .set('Authorization', `Bearer ${owner}`)
    .send({ received_amount_vnd: 450_000 });
  const expected = {
    batch_count: 2,
    carrier_reported_amount_vnd: 2_500_000,
    carrier_reported_waybill_count: 40,
    batches_without_waybill_count: 1,
    bank_received_amount_vnd: 450_000,
    batches_without_bank_data: 1,
  };
  for (const page of [1, 2]) {
    const res = await get(accountant, `${base(period)}?page=${page}&page_size=1`);
    assert.equal(res.status, 200);
    const body = res.body as SettlementBatchListResponse;
    assert.equal(body.data.length, 1);
    assert.deepEqual(body.totals, expected);
  }
  const empty = (await get(owner, base(emptyPeriod))).body as SettlementBatchListResponse;
  assert.deepEqual(empty.totals, {
    batch_count: 0,
    carrier_reported_amount_vnd: 0,
    carrier_reported_waybill_count: 0,
    batches_without_waybill_count: 0,
    bank_received_amount_vnd: 0,
    batches_without_bank_data: 0,
  });
});

test('AC-BAT-01-10 an ungranted account or another shop gets the same 404 and no totals', async () => {
  for (const token of [scopedAccountant, otherOwner]) {
    const res = await get(token, base(period));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'NOT_FOUND');
    assert.equal(res.body.totals, undefined);
  }
  assert.equal((await get(scopedAccountant, base(emptyPeriod))).status, 200);
});
