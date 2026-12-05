import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { StatementWaybillMatchLineResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let scoped: string;
let warehouseRole: string;
let otherOwner: string;
let noAccounts: string;
let account: string;
let otherAccount: string;
let matched: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Batch B1: COD 0 on every line; fees 1000 per line = 4000.
const line = (waybill: string, day: string) =>
  `${waybill},,B1,2026-11-${day},0,1000,0,0,0,0,0,500,0,4000`;
/** One statement file per reporting day (another file hash, so a separate import). */
const csv = (day: string) =>
  [
    HEADER,
    line('mat1-one', day),
    line('MAT1-NONE', day),
    line('MAT1-TWIN', day),
    line('MAT1-OTHER', day),
  ].join('\r\n');

async function session(
  merchant: string,
  role: RoleEnum,
  warehouse_scopes = ['*'],
  carrier_account_scopes = ['*']
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Statement match lines fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes,
      carrier_account_scopes,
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

async function shipment(code: string, accountId: string, wh = 'WH-A') {
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_code: `SO-${randomUUID()}`,
      created_at: new Date(),
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Hà Nội',
      recipient_address: 'Fixture',
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: accountId,
      tracking_code: code,
      current_status: 'DELIVERED',
      declared_weight_g: 500,
    },
  });
  return row.id;
}

async function stage(token: string, content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'match.csv', content }));
  assert.ok([200, 201].includes(res.status), `staging failed: ${res.status}`);
  return res.body.data as { id: string; status: string };
}

const run = (token: string, id: string) =>
  request(app.getHttpServer())
    .post(`/api/v1/carrier-statements/imports/${id}/waybill-matches`)
    .set('Authorization', `Bearer ${token}`);

const read = (token: string | null, id: string, query = '') => {
  const req = request(app.getHttpServer()).get(
    `/api/v1/carrier-statements/imports/${id}/waybill-matches${query}`
  );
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
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error(
      '[FAIL_CLOSED] Statement match line Supertests require a PostgreSQL DATABASE_URL.'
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
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Statement match shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  scoped = await session(shop, 'ACCOUNTANT', ['WH-B']);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  noAccounts = await session(shop, 'ACCOUNTANT', ['*'], []);
  // The account belongs to WH-B, so the WH-B accountant reaches the import; the shipments sit in
  // WH-A, outside that grant (AC-MAT-01-17).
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
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      warehouse_id: whB.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  account = row.id;
  const second = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      warehouse_id: whB.id,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  otherAccount = second.id;
  matched = await shipment(' Mat1-One\t', account);
  await shipment('MAT1-TWIN', account);
  await shipment('mat1-twin ', account);
  await shipment('MAT1-OTHER', otherAccount);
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

const page = (res: request.Response) => (res.body as StatementWaybillMatchLineResponse).data;

test('AC-MAT-01-16 the stored results are read in row order, page by page', async () => {
  const { id } = await stage(owner, csv('25'));
  const empty = await read(accountant, id);
  assert.equal(empty.status, 200);
  assert.deepEqual([page(empty).items, page(empty).next_cursor], [[], null]);
  assert.equal((await run(owner, id)).status, 201);
  const first = await read(accountant, id, '?limit=2');
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.headers.etag, undefined);
  assert.equal(typeof first.body.meta.correlation_id, 'string');
  assert.deepEqual([page(first).import_id, page(first).carrier_account_id], [id, account]);
  assert.deepEqual(page(first).items, [
    {
      row_number: 1,
      waybill: 'MAT1-ONE',
      rule: 'PRIMARY_EXACT',
      status: 'MATCHED',
      reason: null,
      shipment_id: matched,
      shipment_in_scope: true,
    },
    {
      row_number: 2,
      waybill: 'MAT1-NONE',
      rule: 'PRIMARY_EXACT',
      status: 'NO_MATCH',
      reason: 'NO_SOURCE_ORDER_ID',
      shipment_id: null,
      shipment_in_scope: true,
    },
  ]);
  const cursor = page(first).next_cursor;
  assert.equal(typeof cursor, 'string');
  const second = await read(accountant, id, `?limit=2&cursor=${cursor}`);
  assert.deepEqual(
    page(second).items.map((i) => [i.row_number, i.status, i.reason]),
    [
      [3, 'AMBIGUOUS', 'AMBIGUOUS_CANDIDATES'],
      [4, 'NO_MATCH', 'NO_SOURCE_ORDER_ID'],
    ]
  );
  assert.equal(page(second).next_cursor, null);
  const elsewhere = await stage(owner, csv('24'));
  denied(await read(accountant, elsewhere.id, `?cursor=${cursor}`), 400, 'VALIDATION_ERROR');
});

test('AC-MAT-01-17 scope, ids, permission, parameters and a body are refused', async () => {
  const { id } = await stage(owner, csv('23'));
  assert.equal((await run(owner, id)).status, 201);
  const hidden = page(await read(scoped, id));
  assert.deepEqual(
    [hidden.items[0].status, hidden.items[0].shipment_id, hidden.items[0].shipment_in_scope],
    ['MATCHED', null, false]
  );
  assert.ok(!JSON.stringify(hidden).includes(matched));
  denied(await read(otherOwner, id), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(noAccounts, id), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  const blocked = await stage(owner, csv('22').replace(/,0,4000/g, ',1,4000'));
  denied(await read(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  denied(await read(warehouseRole, id), 403, 'FORBIDDEN');
  const unknown = await read(owner, id, '?secret=MAT1-ONE');
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.ok(!JSON.stringify(unknown.body).includes('MAT1-ONE'));
  denied(await read(owner, id, '?limit=1&limit=2'), 400, 'VALIDATION_ERROR');
  const withBody = await read(owner, id).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  assert.equal(withBody.body.error.fields[0].code, 'NOT_ALLOWED');
  const anonymous = await read(null, id).set('Content-Type', 'application/json').send('{}');
  denied(anonymous, 401, 'UNAUTHENTICATED');
});
