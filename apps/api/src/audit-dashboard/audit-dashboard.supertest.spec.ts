import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { AuditDashboardResponse } from '@shipde/contracts';
import request from 'supertest';
import type { PrismaService } from '../prisma/prisma.service';
import { fixtures } from './audit-dashboard-fixture.test';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let opsManager: string;
let warehouseUser: string;
let otherOwner: string;

const dashboard = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/audit-dashboard${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const body = (res: request.Response) => (res.body as AuditDashboardResponse).data;
const statusCount = (res: request.Response, status: string) =>
  body(res).shipment_statuses.find((s) => s.status === status)?.count;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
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
    !parsed ||
    !/^postgres(?:ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Audit dashboard Supertests require a PostgreSQL DATABASE_URL.');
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
  const f = fixtures(app, db);
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Audit dashboard shop' })),
  });
  const account = (merchant: string) =>
    db.carrierAccount.create({
      data: {
        merchant_id: merchant,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: 'unused',
      },
    });
  const mine = (await account(shop)).id;
  const theirs = (await account(other)).id;
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${randomUUID()}`,
      name: 'Kho kiểm toán',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const inWarehouse = await f.shipment(shop, mine, 'DELIVERED', wh.code);
  const unscoped = await f.shipment(shop, mine, 'DELIVERED');
  await f.shipment(shop, mine, 'IN_TRANSIT');
  const foreign = await f.shipment(other, theirs, 'LOST');
  await f.finding(inWarehouse, 'D1_WEIGHT', 'OPEN', 150_000n);
  await f.finding(unscoped, 'D2_FREIGHT', 'CONFIRMED', 40_000n);
  await f.finding(unscoped, 'D2_FREIGHT', 'RESOLVED', 99_000n);
  // A zero amount is a finding but not money at stake.
  await f.finding(unscoped, 'D7_MISSING', 'OPEN', 0n);
  await f.claim(unscoped, 'ACCEPTED', 30_000n, 20_000n);
  await f.claim(unscoped, 'REJECTED', 0n, 0n);
  await f.finding(foreign, 'D1_WEIGHT', 'OPEN', 7_000_000n);
  await f.claim(foreign, 'ACCEPTED', 5_000_000n, 5_000_000n);
  // Rows stored under this shop but linked to the other shop's shipment (the FK is by id only) must
  // change neither shop's figures.
  await f.finding(foreign, 'D1_WEIGHT', 'OPEN', 900_000n, shop);
  await f.claim(foreign, 'ACCEPTED', 800_000n, 800_000n, shop);
  const ownerSession = await f.session(shop, 'OWNER');
  owner = ownerSession.token;
  await f.quality(shop, mine, unscoped.id, ownerSession.userId);
  scoped = (await f.session(shop, 'ACCOUNTANT', [wh.id])).token;
  // RBAC matrix "Run/review audit": Ops manager V, realized as a custom role with the view grant.
  const ops = await db.role.create({
    data: {
      merchant_id: shop,
      name: 'Ops manager',
      permissions: { create: [{ permission: { connect: { code: 'reconciliation:view_audit' } } }] },
    },
  });
  opsManager = (await f.session(shop, 'OPS_CSKH', [wh.id], ops.id)).token;
  warehouseUser = (await f.session(shop, 'WAREHOUSE')).token;
  otherOwner = (await f.session(other, 'OWNER')).token;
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

test('AC-DASH-03-01 statuses, findings and data quality of the session shop', async () => {
  const res = await dashboard(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  assert.equal(statusCount(res, 'DELIVERED'), 2);
  assert.equal(statusCount(res, 'IN_TRANSIT'), 1);
  assert.equal(statusCount(res, 'LOST'), 0);
  const findings = new Map(body(res).findings.map((f) => [f.type, f]));
  assert.deepEqual(findings.get('D1_WEIGHT'), {
    type: 'D1_WEIGHT',
    open_count: 1,
    closed_count: 0,
  });
  assert.deepEqual(findings.get('D2_FREIGHT'), {
    type: 'D2_FREIGHT',
    open_count: 1,
    closed_count: 1,
  });
  assert.equal(findings.get('D7_MISSING')?.open_count, 1);
  assert.deepEqual(body(res).data_quality, {
    statement_rows: { matched_exact: 1, matched_fuzzy: 0, unmatched: 2, ambiguous: 0 },
    import_lines: { valid: 1, warning: 0, error: 1 },
  });
});

test('AC-DASH-03-02 the four money levels are separate integer VND', async () => {
  assert.deepEqual(body(await dashboard(owner)).money_levels, {
    suspected: { count: 1, amount_vnd: 150_000 },
    verified: { count: 1, amount_vnd: 40_000 },
    carrier_accepted: { count: 1, amount_vnd: 30_000 },
    bank_received: { count: 1, amount_vnd: 20_000 },
  });
});

test('AC-DASH-03-03 query parameters and a GET body', async () => {
  const bad = await dashboard(owner, `?merchant_id=${other}`);
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'query');
  assert.doesNotMatch(JSON.stringify(bad.body), new RegExp(other));
  const withBody = await dashboard(owner).set('Content-Type', 'application/json').send('{"x":');
  assert.equal(withBody.status, 200);
});

test('AC-DASH-03-04 another shop sees only its own figures', async () => {
  const theirs = await dashboard(otherOwner);
  assert.equal(theirs.status, 200);
  assert.equal(statusCount(theirs, 'LOST'), 1);
  assert.equal(statusCount(theirs, 'DELIVERED'), 0);
  assert.deepEqual(body(theirs).money_levels.suspected, { count: 1, amount_vnd: 7_000_000 });
  assert.deepEqual(body(theirs).data_quality?.statement_rows.unmatched, 0);
  const mine = body(await dashboard(owner));
  assert.equal(mine.money_levels.carrier_accepted.amount_vnd, 30_000);
});

test('AC-DASH-03-05 a warehouse-scoped reader sees only its warehouse and no data quality', async () => {
  const res = await dashboard(scoped);
  assert.equal(res.status, 200);
  assert.equal(statusCount(res, 'DELIVERED'), 1);
  assert.equal(statusCount(res, 'IN_TRANSIT'), 0);
  assert.equal(body(res).data_quality, null);
  assert.deepEqual(body(res).money_levels, {
    suspected: { count: 1, amount_vnd: 150_000 },
    verified: { count: 0, amount_vnd: 0 },
    carrier_accepted: { count: 0, amount_vnd: 0 },
    bank_received: { count: 0, amount_vnd: 0 },
  });
});

test('AC-DASH-03-06 an Ops manager with the view grant reads its warehouse', async () => {
  const res = await dashboard(opsManager);
  assert.equal(res.status, 200);
  assert.equal(statusCount(res, 'DELIVERED'), 1);
  assert.equal(body(res).data_quality, null);
  assert.deepEqual(body(res).money_levels.suspected, { count: 1, amount_vnd: 150_000 });
});

test('AC-DASH-03-06 no session, no grant and a revoked session', async () => {
  denied(await dashboard(null), 401, 'UNAUTHENTICATED');
  denied(await dashboard(warehouseUser), 403, 'FORBIDDEN');
  const { token } = await fixtures(app, db).session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { merchant_id: shop, status: 'ACTIVE' },
    data: { status: 'REVOKED' },
  });
  const res = await dashboard(token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
