import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { DiscrepancyTypeEnum, RoleEnum } from '@prisma/client';
import type { ShipmentFindingsResponse } from '@shipde/contracts';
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
      full_name: 'Findings fixture',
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

async function shipment(merchant: string, account: string, key: string, warehouse_id?: string) {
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
      current_status: 'DELIVERED',
      declared_weight_g: 500,
      quoted_fee: 30_000n,
      charged_fee: 42_000n,
      cod_amount: 250_000n,
      warehouse_id: warehouse_id ?? null,
    },
  });
  ids[key] = row.id;
  return row;
}

/** One statement row cited as evidence, matched to the given shipment. */
async function statementRow(merchant: string, account: string, shipmentId: string, code: string) {
  const statement = await db.carrierStatement.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum: randomUUID().replace(/-/g, ''),
      file_storage_key: `fixture/${randomUUID()}`,
      rows: {
        create: {
          line_number: 4,
          tracking_code: code,
          fee_type: 'FREIGHT',
          charged_weight_g: 900,
          charged_fee: 45_000n,
          cod_collected: 230_000n,
          raw_data: {},
          match_status: 'MATCHED_EXACT',
          matched_shipment_id: shipmentId,
        },
      },
    },
    select: { rows: { select: { id: true } } },
  });
  return statement.rows[0].id;
}

async function finding(
  merchant: string,
  s: { id: string; tracking_code: string },
  type: DiscrepancyTypeEnum,
  statement_row_id: string | null,
  created_at: Date
) {
  await db.discrepancy.create({
    data: {
      merchant_id: merchant,
      shipment_id: s.id,
      tracking_code: s.tracking_code,
      type,
      amount: 15_000n,
      statement_row_id,
      created_at,
    },
  });
}

const findings = (token: string | null, id: string) => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/shipments/${id}/findings`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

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
    throw new Error('[FAIL_CLOSED] Findings Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Findings shop' })),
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
      name: 'Kho đối soát',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const many = await shipment(shop, mine, 'many', wh.code);
  await shipment(shop, mine, 'none', wh.code);
  const unscoped = await shipment(shop, mine, 'unscoped');
  const foreign = await shipment(other, theirs, 'foreign');
  const myRow = await statementRow(shop, mine, many.id, many.tracking_code);
  // Another shop's row pointing at this shop's shipment must never be shown as evidence.
  const theirRow = await statementRow(other, theirs, many.id, many.tracking_code);
  await finding(shop, many, 'D1_WEIGHT', myRow, new Date('2026-12-01T01:00:00Z'));
  await finding(shop, many, 'D5_COD_MISMATCH', myRow, new Date('2026-12-01T02:00:00Z'));
  await finding(shop, many, 'D2_FREIGHT', theirRow, new Date('2026-12-01T03:00:00Z'));
  await finding(shop, unscoped, 'D7_MISSING', null, new Date('2026-12-01T01:00:00Z'));
  await finding(other, foreign, 'D4_DUPLICATE', null, new Date('2026-12-01T01:00:00Z'));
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

test('AC-AUD-07-01 a waybill lists every finding, each with its rule and evidence', async () => {
  const res = await findings(owner, ids.many);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const data = (res.body as ShipmentFindingsResponse).data;
  assert.equal(data.finding_count, 3);
  assert.deepEqual(
    data.findings.map((f) => f.rule.code),
    ['D1_WEIGHT', 'D5_COD_MISMATCH', 'D2_FREIGHT']
  );
  const [weight, cod, freight] = data.findings;
  assert.deepEqual(
    [
      weight.evidence.expected,
      weight.evidence.observed,
      weight.evidence.statement_row?.line_number,
    ],
    [500, 900, 4]
  );
  assert.deepEqual([cod.evidence.expected, cod.evidence.observed], [250_000, 230_000]);
  // AC-AUD-07-02: the other shop's row is not evidence; the shipment record explains it instead.
  assert.equal(freight.evidence.statement_row, null);
  assert.deepEqual(
    [freight.evidence.expected, freight.evidence.observed, freight.evidence.observed_source],
    [30_000, 42_000, 'SHIPMENT']
  );
  const none = await findings(owner, ids.none);
  assert.equal(none.status, 200);
  assert.deepEqual([none.body.data.finding_count, none.body.data.findings], [0, []]);
});

test('AC-AUD-07-02 another shop, an out-of-scope and a malformed id are the same 404', async () => {
  denied(await findings(owner, ids.foreign), 404, 'RESOURCE_NOT_FOUND');
  denied(await findings(otherOwner, ids.many), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await findings(otherOwner, ids.foreign)).body.data.finding_count, 1);
  denied(await findings(scoped, ids.unscoped), 404, 'RESOURCE_NOT_FOUND');
  assert.equal((await findings(scoped, ids.many)).status, 200);
  denied(await findings(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await findings(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-AUD-07-03 no session, no grant, a GET body and a revoked session', async () => {
  denied(await findings(null, ids.many), 401, 'UNAUTHENTICATED');
  denied(await findings(warehouseUser, ids.many), 403, 'FORBIDDEN');
  denied(await findings(warehouseUser, '%FF'), 403, 'FORBIDDEN');
  const withBody = await findings(owner, ids.many)
    .set('Content-Type', 'application/json')
    .send('{"broken":');
  assert.equal(withBody.status, 200);
  const token = await session(shop, 'OWNER');
  await db.deviceSession.updateMany({
    where: { merchant_id: shop, status: 'ACTIVE' },
    data: { status: 'REVOKED' },
  });
  const res = await findings(token, ids.many);
  denied(res, 401, 'SESSION_INVALID');
  assert.equal(res.body.error.next_action, 'LOGIN');
});
