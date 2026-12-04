import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CodResultPageResponse } from '@shipde/contracts';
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
let account: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Batch B1: COD 150000 + 120000 + 0 + 5000 + 0 = 275000; fees 1000 per line = 5000.
const line = (waybill: string, cod: number, day: string) =>
  `${waybill},,B1,2026-11-${day},${cod},1000,0,0,0,0,0,500,275000,5000`;
/** One statement file per reporting day (another file hash, so a separate import). */
const csv = (day: string) =>
  [
    HEADER,
    line('AUD2L-OK', 150000, day),
    line('AUD2L-SHORT', 120000, day),
    line('AUD2L-RET', 0, day),
    line('AUD2L-NONE', 5000, day),
    line('AUD2L-TRANSIT', 0, day),
  ].join('\r\n');

async function session(merchant: string, role: RoleEnum, warehouse_scopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'COD list fixture',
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

async function shipment(code: string, status: ShipmentStatusEnum, cod: bigint, wh = 'WH-A') {
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_code: `SO-${code}`,
      created_at: new Date(),
      cod_amount: cod,
      recipient_name: 'Fixture',
      recipient_phone: '0900000000',
      recipient_province: 'Hà Nội',
      recipient_address: 'Fixture',
    },
  });
  await db.shipment.create({
    data: {
      merchant_id: shop,
      warehouse_id: wh,
      order_id: order.id,
      order_code: order.order_code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: code,
      current_status: status,
      cod_amount: cod,
    },
  });
}

async function stage(token: string, content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'cod.csv', content }));
  assert.ok([200, 201].includes(res.status), `staging failed: ${res.status}`);
  return res.body.data as { id: string; status: string };
}

const check = (token: string | null, id: string, correlation = randomUUID() as string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/carrier-statements/imports/${id}/cod-findings`)
    .set('x-correlation-id', correlation);
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

const list = (token: string | null, id: string, query = '') => {
  const req = request(app.getHttpServer())
    .get(`/api/v1/carrier-statements/imports/${id}/cod-findings${query}`)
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
    !parsed.protocol.startsWith('postgres') ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error(
      '[FAIL_CLOSED] COD findings list Supertests require a PostgreSQL DATABASE_URL.'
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD list shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  scoped = await session(shop, 'ACCOUNTANT', ['WH-B']);
  warehouseRole = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  // The account belongs to WH-B, so the WH-B accountant reaches the import; the shipments sit in
  // WH-A, outside that grant (AC-AUD-02-08).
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
  await shipment('AUD2L-OK', 'DELIVERED', 150000n);
  await shipment('AUD2L-SHORT', 'DELIVERED', 150000n);
  await shipment('AUD2L-RET', 'RETURNED', 80000n);
  await shipment('AUD2L-TRANSIT', 'IN_TRANSIT', 70000n);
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

test('AC-AUD-02-06 every stored result is listed in row order, filtered and paged', async () => {
  const { id } = await stage(owner, csv('30'));
  assert.equal((await check(accountant, id)).status, 201);
  const res = await list(accountant, id);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as CodResultPageResponse;
  assert.deepEqual([data.import_id, data.carrier_account_id, data.outcome], [id, account, null]);
  assert.deepEqual(
    data.items.map((i) => [i.row_number, i.waybill, i.outcome, i.suspected_amount_vnd]),
    [
      [1, 'AUD2L-OK', 'MATCHED', 0],
      [2, 'AUD2L-SHORT', 'COD_SHORT', 30000],
      [3, 'AUD2L-RET', 'MATCHED', 0],
      [4, 'AUD2L-NONE', 'NO_SHIPMENT', null],
      [5, 'AUD2L-TRANSIT', 'UNVERIFIABLE', null],
    ]
  );
  assert.equal(data.next_cursor, null);
  const matched = (await list(owner, id, '?outcome=MATCHED')).body.data;
  assert.deepEqual(
    matched.items.map((i: { row_number: number }) => i.row_number),
    [1, 3]
  );
  const seen: number[] = [];
  let cursor: string | null = null;
  do {
    const tail: string = cursor ? `&cursor=${cursor}` : '';
    const page = (await list(owner, id, `?limit=2${tail}`)).body.data;
    seen.push(...page.items.map((i: { row_number: number }) => i.row_number));
    cursor = page.next_cursor;
  } while (cursor !== null && seen.length < 10);
  assert.deepEqual(seen, [1, 2, 3, 4, 5]);
  assert.equal(await db.codFinding.count({ where: { import_id: id, merchant_id: shop } }), 5);
});

test('AC-AUD-02-07 query, body, state and id refusals', async () => {
  const { id } = await stage(owner, csv('29'));
  denied(await list(owner, id), 409, 'COD_CHECK_NOT_RUN');
  assert.equal((await check(owner, id)).status, 201);
  denied(await list(owner, id, '?outcome=SHORT'), 400, 'VALIDATION_ERROR');
  denied(await list(owner, id, '?limit=1&limit=2'), 400, 'VALIDATION_ERROR');
  denied(await list(owner, id, '?page=2'), 400, 'VALIDATION_ERROR');
  denied(await list(owner, id, '?cursor=WzFd'), 400, 'VALIDATION_ERROR');
  const withBody = await list(owner, id).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
  const blocked = await stage(owner, csv('28').replace(/275000,5000/g, '1,5000'));
  denied(await list(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  denied(await list(otherOwner, id), 404, 'RESOURCE_NOT_FOUND');
  denied(await list(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await list(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  denied(await list(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-AUD-02-08 order scope, permission and session are checked; nothing is written', async () => {
  const { id } = await stage(owner, csv('27'));
  assert.equal((await check(owner, id)).status, 201);
  const audits = await db.auditLog.count({ where: { merchant_id: shop, entity_id: id } });
  denied(await list(scoped, id, '?limit=1'), 403, 'FORBIDDEN');
  denied(await list(warehouseRole, id), 403, 'FORBIDDEN');
  denied(await list(null, id), 401, 'UNAUTHENTICATED');
  assert.equal((await list(accountant, id)).status, 200);
  assert.equal(await db.auditLog.count({ where: { merchant_id: shop, entity_id: id } }), audits);
  assert.equal(await db.codFinding.count({ where: { import_id: id, merchant_id: shop } }), 5);
});
