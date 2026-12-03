import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { MatchingStatusEnum, RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CodDrillDownResponse, CodLedgerListResponse } from '@shipde/contracts';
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
const checksums: string[] = [];

async function session(merchant: string, role: RoleEnum, warehouse_scopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'COD drill-down fixture',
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

async function statement(
  merchant: string,
  account: string,
  rows: [string, bigint, MatchingStatusEnum?][]
) {
  const checksum = randomUUID().replace(/-/g, '');
  checksums.push(checksum);
  await db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum,
      file_storage_key: `fixture/${randomUUID()}`,
      rows: {
        create: rows.map(([shipmentId, cod, status], i) => ({
          line_number: i + 1,
          tracking_code: 'FIXTURE',
          fee_type: 'COD',
          cod_collected: cod,
          raw_data: { recipient_phone: '0901234567' },
          match_status: status ?? 'MATCHED_EXACT',
          matched_shipment_id: shipmentId,
        })),
      },
    },
  });
}

const get = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(path).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const drill = (token: string | null, id: string, suffix = '') =>
  get(token, `/api/v1/cod-ledger/${id}/drill-down${suffix}`);
const data = (res: request.Response) => (res.body as CodDrillDownResponse).data;

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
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
    throw new Error('[FAIL_CLOSED] COD drill-down Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD drill-down shop' })),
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
  await shipment(shop, mine, 'transit', 90_000n, 'IN_TRANSIT');
  const foreign = await shipment(other, theirs, 'foreign', 70_000n);
  await statement(shop, mine, [
    [matched, 250_000n],
    [short, 200_000n],
    [short, 50_000n, 'MATCHED_FUZZY'],
  ]);
  // Another shop's statement row pointing at this shop's shipment must never appear here.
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

test('AC-REP-01-01 a ledger line drills down to its rule and source rows', async () => {
  const res = await drill(owner, ids.short);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const out = data(res);
  // The summary is exactly the line listCodLedger shows.
  const list = (await get(owner, '/api/v1/cod-ledger')).body as CodLedgerListResponse;
  assert.deepEqual(
    out.summary,
    list.data.find((l) => l.shipment_id === ids.short)
  );
  assert.equal(out.summary.state, 'SHORT');
  assert.deepEqual(out.rule, {
    rule_id: 'FEAT-COD-01/D5',
    counted_match_status: 'MATCHED_EXACT',
    counted_row_count: 1,
    excluded_row_count: 1,
  });
  assert.deepEqual(
    out.source_rows.map((r) => [r.line_number, r.cod_collected_vnd, r.match_status, r.counted]),
    [
      [2, 200_000, 'MATCHED_EXACT', true],
      [3, 50_000, 'MATCHED_FUZZY', false],
    ]
  );
  assert.equal(out.source_rows[0].evidence.file_sha256, checksums[0]);
  assert.equal(out.source_rows[0].evidence.period_start, '2026-11-01');
  assert.equal(out.source_rows_truncated, false);
  // The raw carrier payload never leaves the API.
  assert.doesNotMatch(JSON.stringify(res.body), /0901234567/);
});

test('AC-REP-01-02 another shop sees neither the line nor its rows count here', async () => {
  const mine = data(await drill(owner, ids.matched));
  assert.deepEqual(
    mine.source_rows.map((r) => r.evidence.file_sha256),
    [checksums[0]]
  );
  assert.equal(mine.summary.state, 'MATCHED');
  denied(await drill(otherOwner, ids.matched), 404, 'NOT_FOUND');
  denied(await drill(owner, ids.foreign), 404, 'NOT_FOUND');
  assert.equal((await drill(otherOwner, ids.foreign)).status, 200);
});

test('AC-REP-01-03 no session, no grant, unknown and non-ledger shipments', async () => {
  denied(await drill(null, ids.matched), 401, 'UNAUTHENTICATED');
  denied(await drill(warehouseUser, ids.matched), 403, 'FORBIDDEN');
  // Authorization first: an unauthorized caller learns nothing from a malformed id.
  denied(await drill(warehouseUser, '%FF'), 403, 'FORBIDDEN');
  denied(await drill(owner, randomUUID()), 404, 'NOT_FOUND');
  denied(await drill(owner, ids.transit), 404, 'NOT_FOUND');
  const query = await drill(owner, ids.matched, '?merchant_id=0901234567');
  denied(query, 400, 'VALIDATION_ERROR');
  assert.equal(query.body.error.fields[0].field, 'query');
  assert.doesNotMatch(JSON.stringify(query.body), /0901234567|merchant_id/);
});

test('AC-REP-01-04 a malformed id is the canonical 404 and a scoped reader stays in scope', async () => {
  denied(await drill(owner, '%FF'), 404, 'NOT_FOUND');
  denied(await drill(owner, 'not-a-uuid'), 404, 'NOT_FOUND');
  assert.equal((await drill(scoped, ids.matched)).status, 200);
  // A line with neither branch nor warehouse is visible only to tenant-wide readers.
  denied(await drill(scoped, ids.short), 404, 'NOT_FOUND');
});

test('AC-REP-01-05 a body on the GET is ignored and a revoked session says LOGIN', async () => {
  const withBody = await drill(owner, ids.matched)
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(withBody.status, 200);
  const token = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { merchant_id: shop, status: 'ACTIVE' },
    data: { status: 'REVOKED' },
  });
  const res = await drill(token, ids.matched);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
