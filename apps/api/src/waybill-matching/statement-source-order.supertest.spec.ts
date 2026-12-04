import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let scoped: string;
let account: string;
const ship: Record<string, string> = {};

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
/** One statement per day; fees 1000 per line, so the batch fee total is 1000 × lines. */
const csv = (day: string, lines: [string, string][]) =>
  [
    HEADER,
    ...lines.map(
      ([waybill, order]) =>
        `${waybill},${order},B1,2026-11-${day},0,1000,0,0,0,0,0,500,0,${1000 * lines.length}`
    ),
  ].join('\r\n');

async function session(role: RoleEnum, warehouse_scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'Source order match fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes: ['*'],
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return token;
}

/** A shipment of `order_code` (one order per code, so a second call is a re-shipment). */
async function parcel(tracking_code: string, order_code: string, accountId: string) {
  const order =
    (await db.order.findFirst({ where: { merchant_id: shop, order_code } })) ??
    (await db.order.create({
      data: {
        merchant_id: shop,
        warehouse_id: 'WH-A',
        order_code,
        created_at: new Date(),
        recipient_name: 'Fixture',
        recipient_phone: '0900000000',
        recipient_province: 'Hà Nội',
        recipient_address: 'Fixture',
      },
    }));
  const row = await db.shipment.create({
    data: {
      merchant_id: shop,
      warehouse_id: 'WH-A',
      order_id: order.id,
      order_code,
      carrier_code: 'GHN',
      carrier_account_id: accountId,
      tracking_code,
      current_status: 'DELIVERED',
      declared_weight_g: 500,
    },
  });
  ship[tracking_code] = row.id;
}

async function stage(content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'orders.csv', content }));
  assert.ok([200, 201].includes(res.status), `staging failed: ${res.status}`);
  assert.equal(res.body.data.status, 'STAGED');
  return res.body.data.id as string;
}

const check = (token: string, id: string) =>
  request(app.getHttpServer())
    .post(`/api/v1/carrier-statements/imports/${id}/waybill-matches`)
    .set('Authorization', `Bearer ${token}`);

const results = (id: string) =>
  db.waybillMatchResult.findMany({
    where: { import_id: id, merchant_id: shop },
    orderBy: { row_number: 'asc' },
  });

before(async () => {
  // Same database rule as the FEAT-MAT-01 statement suite: DATABASE_URL, or CI's own database.
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !parsed.protocol.startsWith('postgres') || parsed.pathname.length < 2)
    throw new Error(
      '[FAIL_CLOSED] Source order match Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(StorageService)
    .useValue(storage)
    .compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.create({ data: { id: shop, code: shop, name: 'Source order match shop' } });
  owner = await session('OWNER');
  scoped = await session('ACCOUNTANT', ['WH-B']);
  // The account belongs to WH-B, so the WH-B accountant reaches the import; parcels sit in WH-A.
  const whB = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: 'WH-B',
      name: 'Warehouse B',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  const accountRow = (label: string) =>
    db.carrierAccount.create({
      data: {
        merchant_id: shop,
        warehouse_id: whB.id,
        carrier_code: 'GHN',
        label,
        encrypted_credentials: 'fixture',
        environment: 'sandbox',
      },
    });
  account = (await accountRow(randomUUID())).id;
  const otherAccount = (await accountRow(randomUUID())).id;
  await parcel('MAT2-ONE', 'ORD-ONE', account);
  await parcel('MAT2-R1', 'ORD-TWICE', account);
  await parcel('MAT2-R2', 'ORD-TWICE', account);
  await parcel('MAT2-OTHER', 'ORD-OTHER', otherAccount);
  await parcel('MAT2-KNOWN', 'ORD-KNOWN', account);
  await parcel('MAT2-AMB', 'ORD-AMB1', account);
  await parcel('mat2-amb ', 'ORD-AMB2', account);
  await parcel('MAT2-SOLO', 'ORD-SOLO', account);
});

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: shop } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-MAT-02-06/07 the statement run applies the source order id only after a waybill miss', async () => {
  const id = await stage(
    csv('25', [
      ['MAT2-X1', ' ORD-ONE '],
      ['MAT2-X2', 'ORD-TWICE'],
      ['MAT2-X3', 'ord-one'],
      ['MAT2-X4', 'ORD-OTHER'],
      ['MAT2-X5', ''],
      ['MAT2-KNOWN', 'ORD-ONE'],
      ['MAT2-AMB', 'ORD-ONE'],
      ['MAT2-X8', 'ORD-KNOWN'],
    ])
  );
  const res = await check(owner, id);
  assert.equal(res.status, 201);
  assert.deepEqual(res.body.data.counts, { MATCHED: 2, NO_MATCH: 3, AMBIGUOUS: 3 });
  const rows = await results(id);
  assert.deepEqual(
    rows.map((r) => [r.row_number, r.rule, r.status, r.reason, r.shipment_id]),
    [
      [1, 'SECONDARY_EXACT', 'MATCHED', null, ship['MAT2-ONE']],
      [2, 'SECONDARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
      [3, 'SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE', null],
      // Only another account's shipment carries this order code.
      [4, 'SECONDARY_EXACT', 'NO_MATCH', 'NO_CANDIDATE', null],
      [5, 'PRIMARY_EXACT', 'NO_MATCH', 'NO_SOURCE_ORDER_ID', null],
      [6, 'PRIMARY_EXACT', 'MATCHED', null, ship['MAT2-KNOWN']],
      [7, 'PRIMARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
      // Line 6 already claims this parcel through its own waybill.
      [8, 'SECONDARY_EXACT', 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES', null],
    ]
  );
  const audit = await db.auditLog.findFirstOrThrow({
    where: {
      merchant_id: shop,
      entity_id: id,
      action: 'carrier_statement_import.waybills_matched',
    },
  });
  assert.equal((audit.new_value as { secondary_matched: number }).secondary_matched, 1);
  assert.equal(/ORD|MAT2|[0-9a-f]{8}-/i.test(JSON.stringify(audit.new_value)), false);
});

test('AC-MAT-02-08 a secondary match outside the warehouse grant stores nothing; the owner stores it', async () => {
  const id = await stage(csv('24', [['MAT2-Y1', 'ORD-SOLO']]));
  const denied = await check(scoped, id);
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error.code, 'FORBIDDEN');
  assert.equal((await results(id)).length, 0);
  assert.equal((await check(owner, id)).status, 201);
  const [stored] = await results(id);
  assert.deepEqual(
    [stored.rule, stored.status, stored.shipment_id],
    ['SECONDARY_EXACT', 'MATCHED', ship['MAT2-SOLO']]
  );
});
