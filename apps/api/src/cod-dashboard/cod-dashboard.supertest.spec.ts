import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CodDashboard } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let warehouseUser: string;
let otherOwner: string;
const ids: Record<string, string> = {};

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'COD dashboard fixture',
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

async function shipment(
  merchant: string,
  account: string,
  key: string,
  cod: bigint,
  status: ShipmentStatusEnum = 'DELIVERED',
  warehouse_id: string | null = null,
  delivered_at = new Date()
) {
  const code = `${key}-${randomUUID()}`;
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
      order_code: code,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Test',
      recipient_address: 'Test',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: merchant,
      order_id: order.id,
      order_code: code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: code.toUpperCase(),
      current_status: status,
      cod_amount: cod,
      warehouse_id,
      delivered_at: status === 'DELIVERED' ? delivered_at : null,
    },
  });
  ids[key] = row.id;
  return row.id;
}

async function statement(merchant: string, account: string, rows: [string, bigint, string?][]) {
  return db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum: randomUUID().replace(/-/g, ''),
      file_storage_key: `fixture/${randomUUID()}`,
      rows: {
        create: rows.map(([shipmentId, cod, status], i) => ({
          line_number: i + 1,
          tracking_code: 'FIXTURE',
          fee_type: 'COD',
          cod_collected: cod,
          raw_data: {},
          match_status: (status ?? 'MATCHED_EXACT') as 'MATCHED_EXACT',
          matched_shipment_id: shipmentId,
        })),
      },
    },
  });
}

const dashboard = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/cod-ledger/dashboard${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const view = (res: request.Response) => (res.body as { data: CodDashboard }).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL, else the CI runner's database only when GITHUB_ACTIONS is 'true'; else fail fast.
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
    throw new Error('[FAIL_CLOSED] COD dashboard Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD dashboard shop' })),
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
      name: 'Kho COD',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const matched = await shipment(shop, mine, 'matched', 250_000n, 'DELIVERED', wh.code);
  const short = await shipment(shop, mine, 'short', 300_000n);
  const stale = await shipment(shop, mine, 'stale', 40_000n, 'DELIVERED', null, new Date(0));
  const twice = await shipment(shop, mine, 'twice', 100_000n);
  await shipment(shop, mine, 'awaiting', 80_000n);
  await shipment(shop, mine, 'transit', 90_000n, 'IN_TRANSIT');
  await shipment(shop, mine, 'nocod', 0n);
  const foreign = await shipment(other, theirs, 'foreign', 70_000n);
  ids.st1 = (
    await statement(shop, mine, [
      [matched, 250_000n],
      [short, 200_000n],
      [short, 50_000n, 'MATCHED_FUZZY'],
      [twice, 100_000n],
      [stale, 40_000n],
    ])
  ).id;
  ids.st2 = (await statement(shop, mine, [[twice, 100_000n]])).id;
  // Another shop's statement row pointing at this shop's shipment must never count.
  await statement(other, theirs, [
    [matched, 1n],
    [foreign, 70_000n],
  ]);
  owner = await session(shop, 'OWNER');
  scoped = await session(shop, 'ACCOUNTANT', [wh.id]);
  warehouseUser = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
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

const batch = (res: request.Response, id: string) => {
  const b = view(res).batches.find((x) => x.statement_id === id);
  return [b?.shipment_count, b?.carrier_reported_cod_vnd, b?.bank_status, b?.bank_received_vnd];
};

test('AC-DASH-04-01 totals, states and batches compare carrier reports; bank stays unproven', async () => {
  const res = await dashboard(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const data = view(res);
  // matched, short, twice and awaiting; fuzzy rows, in-transit, zero-COD and stale lines excluded.
  assert.deepEqual(data.totals, {
    shipment_count: 4,
    expected_cod_vnd: 730_000,
    carrier_reported_cod_vnd: 450_000,
    difference_vnd: -100_000,
    awaiting_report_count: 1,
  });
  assert.deepEqual(
    data.states.map((s) => s.shipment_count),
    [1, 1, 1, 0, 1]
  );
  assert.deepEqual([data.bank.status, data.bank.received_cod_vnd], ['NO_EVIDENCE', null]);
  assert.equal(data.batch_count, 2);
  assert.deepEqual(batch(res, ids.st1), [3, 550_000, 'NO_EVIDENCE', null]);
  assert.deepEqual(batch(res, ids.st2), [1, 100_000, 'NO_EVIDENCE', null]);
});

test('AC-DASH-04-02 another shop sees only its own figures and never moves this shop', async () => {
  // AC-01 shows this shop's totals unmoved by the other shop's row naming its shipment.
  const t = view(await dashboard(otherOwner));
  assert.deepEqual([t.totals.shipment_count, t.totals.expected_cod_vnd], [1, 70_000]);
  assert.equal(t.batches[0].carrier_reported_cod_vnd, 70_000);
});

test('AC-DASH-04-03 no session, no grant and a valid reader', async () => {
  denied(await dashboard(null), 401, 'UNAUTHENTICATED');
  denied(await dashboard(warehouseUser), 403, 'FORBIDDEN');
});

test('AC-DASH-04-04 window, carrier filter and query errors', async () => {
  const jt = await dashboard(owner, '?carrier_code=JT_EXPRESS');
  assert.equal(view(jt).carrier_code, 'JT');
  assert.deepEqual([view(jt).totals.shipment_count, view(jt).batch_count], [0, 0]);
  assert.equal(
    view(await dashboard(owner, '?from=2026-01-01&to=2026-01-31')).totals.shipment_count,
    0
  );
  const bad = await dashboard(owner, '?carrier_code=0901234567');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'carrier_code');
  assert.doesNotMatch(JSON.stringify(bad.body), /0901234567/);
  denied(await dashboard(owner, '?from=2026-02-30'), 400, 'VALIDATION_ERROR');
  denied(await dashboard(owner, `?merchant_id=${other}`), 400, 'VALIDATION_ERROR');
});

test('AC-DASH-04-05 a warehouse-scoped reader sees only its warehouse, batches included', async () => {
  const res = await dashboard(scoped);
  const t = view(res).totals;
  assert.deepEqual([t.shipment_count, t.expected_cod_vnd, view(res).batch_count], [1, 250_000, 1]);
  assert.deepEqual(batch(res, ids.st1), [1, 250_000, 'NO_EVIDENCE', null]);
});

test('AC-DASH-04-06 a body on the GET is ignored and a revoked session says LOGIN', async () => {
  const withBody = await dashboard(owner)
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(withBody.status, 200);
  const token = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { merchant_id: shop, status: 'ACTIVE' },
    data: { status: 'REVOKED' },
  });
  const res = await dashboard(token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
