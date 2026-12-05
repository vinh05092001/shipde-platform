import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { CarrierStatementValidationIssueListResponse } from '@shipde/contracts';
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
let warehouse: string;
let otherOwner: string;
let account: string;

/** Private storage stand-in: the suite needs no object store (FEAT-IMP-04 D12). */
const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const L1 = 'GH123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Statement validation fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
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

async function upload(content: string) {
  const res = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(JSON.stringify({ carrier_account_id: account, file_name: 'a.csv', content }));
  assert.equal(res.status, 201);
  return res.body.data.id as string;
}

const read = (token: string | null, id: string, query = '') => {
  const req = request(app.getHttpServer()).get(
    `/api/v1/carrier-statements/imports/${id}/validation/issues${query}`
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
    previousUrl?.trim() ||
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
      '[FAIL_CLOSED] Statement validation issue-line Supertests require a PostgreSQL URL.'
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Statement validation shop' })),
  });
  owner = await session(shop, 'OWNER');
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const row = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  account = row.id;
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

const page = (res: request.Response) => {
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  return (res.body as CarrierStatementValidationIssueListResponse).data;
};

/** Rows 1 (INVALID_AMOUNT on cod_vnd), 2 (VALID), 3 and 4 (DUPLICATE_WAYBILL), 5 (weight blank). */
async function blocked(tag: string) {
  const a = L1.replace('GH123', `GH${tag}1`);
  const b = L2.replace('GH124', `GH${tag}2`);
  const content = [
    HEADER,
    a.replace(',150000,22000', ',1.5,22000'),
    b,
    b,
    b,
    a.replace('GH', 'GX').replace(',500,', ',,'),
  ].join('\r\n');
  return upload(content);
}

test('AC-IMP-02-06 issue lines in row order with only matching issues and no values, over two pages', async () => {
  const id = await blocked('61');
  const all = page(await read(owner, id));
  assert.equal(all.import_id, id);
  assert.deepEqual(
    all.items.map((i) => [i.row_number, i.status, i.issues.map((x) => x.code)]),
    [
      [1, 'ERROR', ['INVALID_AMOUNT']],
      [3, 'WARNING', ['DUPLICATE_WAYBILL']],
      [4, 'WARNING', ['DUPLICATE_WAYBILL']],
      [5, 'WARNING', ['DATA_INCOMPLETE']],
    ]
  );
  assert.equal(all.next_cursor, null);
  assert.doesNotMatch(JSON.stringify(all), /GH61|1\.5/, 'no stored value is echoed');

  const first = page(await read(owner, id, '?severity=WARNING&limit=2'));
  assert.deepEqual(
    first.items.map((i) => i.row_number),
    [3, 4]
  );
  assert.ok(first.next_cursor);
  const second = page(
    await read(owner, id, `?severity=WARNING&limit=2&cursor=${first.next_cursor}`)
  );
  assert.deepEqual(
    second.items.map((i) => i.row_number),
    [5]
  );
  assert.equal(second.next_cursor, null);

  const amount = page(await read(owner, id, '?field=cod_vnd&code=INVALID_AMOUNT'));
  assert.deepEqual(
    amount.items.map((i) => i.row_number),
    [1]
  );
  assert.deepEqual(page(await read(owner, id, '?code=INVALID_DATE')).items, []);
});

test('AC-IMP-02-07 query, cursor, session, grant, shop, id and body errors are canonical', async () => {
  const id = await blocked('71');
  const other = await blocked('72');
  denied(await read(owner, id, '?status=ERROR'), 400, 'VALIDATION_ERROR');
  denied(await read(owner, id, '?code=REQUIRED&code=REQUIRED'), 400, 'VALIDATION_ERROR');
  denied(await read(owner, id, '?severity=ERROR'), 400, 'VALIDATION_ERROR');
  const first = page(await read(owner, id, '?limit=1'));
  const foreignCursor = await read(owner, other, `?limit=1&cursor=${first.next_cursor}`);
  denied(foreignCursor, 400, 'VALIDATION_ERROR');
  assert.equal(foreignCursor.body.error.fields[0].code, 'INVALID_CURSOR');
  denied(await read(null, id), 401, 'UNAUTHENTICATED');
  denied(await read(warehouse, id), 403, 'FORBIDDEN');
  const foreign = await read(otherOwner, id);
  denied(foreign, 404, 'RESOURCE_NOT_FOUND');
  assert.deepEqual((await read(otherOwner, randomUUID())).body.error, foreign.body.error);
  denied(await read(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await read(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await read(owner, id).set('Content-Type', 'application/json').send('{"a":1}');
  denied(withBody, 400, 'VALIDATION_ERROR');
});

test('AC-IMP-02-08 a malformed line on the page fails closed and is never filtered away', async () => {
  const id = await blocked('81');
  const where = { import_id: id, merchant_id: shop, row_number: 4 };
  await db.carrierStatementImportLine.updateMany({
    where,
    data: { issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING', v: 1 }] },
  });
  denied(await read(owner, id), 500, 'INTERNAL_ERROR');
  await db.carrierStatementImportLine.updateMany({
    where,
    data: { issues: { field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' } },
  });
  // Not an array: the filter cannot match it, yet the line is read and fails closed.
  denied(await read(owner, id, '?code=DATA_INCOMPLETE'), 500, 'INTERNAL_ERROR');
  await db.carrierStatementImportLine.updateMany({
    where,
    data: { issues: [{ field: 'row_structure', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }] },
  });
  denied(await read(owner, id, '?severity=WARNING'), 500, 'INTERNAL_ERROR');
});
