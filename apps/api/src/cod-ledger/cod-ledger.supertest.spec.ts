import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CodLedgerListResponse } from '@shipde/contracts';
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
      full_name: 'COD ledger fixture',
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
  warehouse_id: string | null = null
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
      delivered_at: status === 'DELIVERED' ? new Date() : null,
    },
  });
  ids[key] = row.id;
  return row.id;
}

async function statement(merchant: string, account: string, rows: [string, bigint, string?][]) {
  await db.carrierStatement.create({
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

const ledger = (token: string | null, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/cod-ledger${query}`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const lines = (res: request.Response) =>
  new Map((res.body as CodLedgerListResponse).data.map((l) => [l.shipment_id, l]));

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
    throw new Error('[FAIL_CLOSED] COD ledger Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD ledger shop' })),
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
  const twice = await shipment(shop, mine, 'twice', 100_000n);
  await shipment(shop, mine, 'awaiting', 80_000n);
  await shipment(shop, mine, 'transit', 90_000n, 'IN_TRANSIT');
  await shipment(shop, mine, 'nocod', 0n);
  const foreign = await shipment(other, theirs, 'foreign', 70_000n);
  await statement(shop, mine, [
    [matched, 250_000n],
    [short, 200_000n],
    [short, 50_000n, 'MATCHED_FUZZY'],
    [twice, 100_000n],
  ]);
  await statement(shop, mine, [[twice, 100_000n]]);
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

test('AC-COD-01-01 the ledger compares expected with exact-matched carrier COD', async () => {
  const res = await ledger(owner);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const byId = lines(res);
  assert.equal(byId.get(ids.matched)?.state, 'MATCHED');
  assert.equal(byId.get(ids.matched)?.carrier_reported_cod_vnd, 250_000);
  // The fuzzy row is not a carrier report: only 200 000 of 300 000 counts.
  assert.equal(byId.get(ids.short)?.state, 'SHORT');
  assert.equal(byId.get(ids.short)?.difference_vnd, -100_000);
  assert.equal(byId.get(ids.twice)?.state, 'MULTIPLE_STATEMENTS');
  assert.equal(byId.get(ids.twice)?.statement_count, 2);
  // D5: the duplicate statement is not summed into a 100,000 overage.
  assert.equal(byId.get(ids.twice)?.carrier_reported_cod_vnd, null);
  assert.equal(byId.get(ids.twice)?.difference_vnd, null);
  assert.deepEqual(
    byId.get(ids.twice)?.statement_reports.map((r) => r.carrier_reported_cod_vnd),
    [100_000, 100_000]
  );
  assert.equal(byId.get(ids.awaiting)?.state, 'AWAITING_CARRIER_REPORT');
  assert.equal(byId.get(ids.awaiting)?.carrier_reported_cod_vnd, null);
});

test('AC-COD-01-02 another shop sees neither the lines nor counts its statements here', async () => {
  const mine = lines(await ledger(owner));
  assert.equal(mine.has(ids.foreign), false);
  assert.equal(mine.get(ids.matched)?.carrier_reported_cod_vnd, 250_000);
  const theirs = await ledger(otherOwner);
  assert.equal(theirs.status, 200);
  assert.deepEqual([...lines(theirs).keys()], [ids.foreign]);
});

test('AC-COD-01-03 no session, no grant and a valid reader', async () => {
  denied(await ledger(null), 401, 'UNAUTHENTICATED');
  denied(await ledger(warehouseUser), 403, 'FORBIDDEN');
  assert.equal((await ledger(scoped)).status, 200);
});

test('AC-COD-01-04 only delivered COD shipments, filters, paging and query errors', async () => {
  const all = lines(await ledger(owner));
  assert.equal(all.size, 4);
  assert.equal(all.has(ids.transit) || all.has(ids.nocod), false);
  assert.equal((await ledger(owner, '?carrier_code=JT')).body.data.length, 0);
  const alias = await ledger(owner, '?carrier_code=JT_EXPRESS');
  assert.equal(alias.status, 200);
  assert.equal(alias.body.data.length, 0);
  assert.equal(lines(await ledger(owner, '?carrier_code=GHN')).size, 4);
  const page = await ledger(owner, '?page=2&page_size=3');
  assert.equal(page.body.data.length, 1);
  assert.deepEqual(
    { page: page.body.meta.page, page_size: page.body.meta.page_size },
    { page: 2, page_size: 3 }
  );
  const bad = await ledger(owner, '?carrier_code=0901234567');
  denied(bad, 400, 'VALIDATION_ERROR');
  assert.equal(bad.body.error.fields[0].field, 'carrier_code');
  assert.doesNotMatch(JSON.stringify(bad.body), /0901234567/);
  denied(await ledger(owner, `?merchant_id=${other}`), 400, 'VALIDATION_ERROR');
});

test('AC-COD-01-05 a warehouse-scoped reader sees only its warehouse', async () => {
  const res = await ledger(scoped);
  assert.deepEqual([...lines(res).keys()], [ids.matched]);
});

test('AC-COD-01-06 a body on the GET is ignored and a revoked session says LOGIN', async () => {
  const withBody = await ledger(owner).set('Content-Type', 'application/json').send('{"broken":');
  assert.equal(withBody.status, 200);
  const token = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { merchant_id: shop, status: 'ACTIVE' },
    data: { status: 'REVOKED' },
  });
  const res = await ledger(token);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
