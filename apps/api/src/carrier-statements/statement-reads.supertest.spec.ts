import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  CarrierStatementImportListResponse,
  CarrierStatementLineListResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const BASE = '/api/v1/carrier-statements/imports';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let warehouse: string;
let scoped: string;
let otherOwner: string;
let account: string;
const uploaded: Array<{ id: string; body: unknown }> = [];

/** Private storage stand-in (A1 D12): the reads never touch it. */
const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const L1 = 'GH123,SO-1,BATCH-A,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,BATCH-A,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
const L2_NO_WEIGHT = 'GH124,,BATCH-A,2026-11-30,0,18000,0,0,500,0,1850,,150000,48950';
const L3_BAD = 'GH126,,BATCH-B,2026-11-30,1.5,1000,0,0,0,0,0,100,0,1000';
const CLEAN = [HEADER, L1, L2].join('\r\n');
const MIXED = [HEADER, L1, L2_NO_WEIGHT, L3_BAD].join('\r\n');

async function session(merchant: string, role: RoleEnum, accounts = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Statement read fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: accounts,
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

/** Built only when awaited. */
const get = (path: string, token: string | null = owner) => {
  const req = request(app.getHttpServer()).get(path).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string, field?: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
  if (field) assert.equal(res.body.error.fields[0].field, field);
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
    throw new Error('[FAIL_CLOSED] Statement read Supertests require a PostgreSQL DATABASE_URL.');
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
  applyBodyParsers(app, 5 * 1024 * 1024, 8 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Statement read shop' })),
  });
  const accounts = await Promise.all(
    [0, 1].map(() =>
      db.carrierAccount.create({
        data: {
          merchant_id: shop,
          carrier_code: 'GHN',
          label: randomUUID(),
          encrypted_credentials: 'fixture',
          environment: 'sandbox',
        },
      })
    )
  );
  account = accounts[0].id;
  owner = await session(shop, 'OWNER');
  warehouse = await session(shop, 'WAREHOUSE');
  scoped = await session(shop, 'ACCOUNTANT', [accounts[1].id]);
  otherOwner = await session(other, 'OWNER');
  // Revisions 1..3 through the real A1 upload: clean, mixed (BLOCKED), clean again (new bytes).
  for (const content of [CLEAN, MIXED, CLEAN.replace('GH124', 'GH125')]) {
    const res = await request(app.getHttpServer())
      .post(BASE)
      .set('Authorization', `Bearer ${owner}`)
      .set('Content-Type', 'application/json')
      .send(JSON.stringify({ carrier_account_id: account, file_name: 'statement.csv', content }));
    assert.equal(res.status, 201);
    uploaded.push({ id: res.body.data.id, body: res.body.data });
  }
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

test('AC-IMP-04-07 imports of one account are listed newest first with a bound cursor', async () => {
  const first = await get(`${BASE}?carrier_account_id=${account}&limit=2`);
  assert.equal(first.status, 200);
  assert.equal(first.headers['cache-control'], 'private, no-store');
  assert.equal(first.headers.etag, undefined);
  const page1 = first.body as CarrierStatementImportListResponse;
  assert.deepEqual(
    page1.data.items.map((i) => [i.revision, i.status]),
    [
      [3, 'STAGED'],
      [2, 'BLOCKED'],
    ]
  );
  assert.equal(page1.data.items[1].error_line_count, 1);
  assert.equal(
    'storage_path' in page1.data.items[0] || 'merchant_id' in page1.data.items[0],
    false
  );
  const cursor = page1.data.next_cursor as string;
  const second = await get(`${BASE}?carrier_account_id=${account}&limit=2&cursor=${cursor}`);
  const page2 = second.body as CarrierStatementImportListResponse;
  assert.deepEqual(
    page2.data.items.map((i) => i.revision),
    [1]
  );
  assert.equal(page2.data.next_cursor, null);
  // The cursor cannot continue another listing (here: the lines of an import).
  const misuse = await get(`${BASE}/${uploaded[1].id}/lines?cursor=${cursor}`);
  denied(misuse, 400, 'VALIDATION_ERROR', 'cursor');
});

test('AC-IMP-04-08 one import reads exactly as the upload answered it', async () => {
  const res = await get(`${BASE}/${uploaded[1].id.toUpperCase()}`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.data, uploaded[1].body);
});

test('AC-IMP-04-09 lines are filtered by status, batch and issue code and paged in row order', async () => {
  const lines = `${BASE}/${uploaded[1].id}/lines`;
  const all = (await get(`${lines}?limit=2`)).body as CarrierStatementLineListResponse;
  assert.equal(all.data.import_id, uploaded[1].id);
  assert.deepEqual(
    all.data.items.map((l) => [l.row_number, l.status]),
    [
      [1, 'VALID'],
      [2, 'WARNING'],
    ]
  );
  assert.equal(all.data.items[0].fee_total_vnd, 28600);
  assert.equal(all.data.items[0].raw_payload.waybill, 'GH123');
  assert.match(all.data.items[0].raw_sha256, /^[0-9a-f]{64}$/);
  const rest = await get(`${lines}?limit=2&cursor=${all.data.next_cursor}`);
  assert.deepEqual(
    rest.body.data.items.map((l: { row_number: number }) => l.row_number),
    [3]
  );
  assert.equal(rest.body.data.next_cursor, null);
  const errors = (await get(`${lines}?status=ERROR`)).body as CarrierStatementLineListResponse;
  assert.deepEqual(errors.data.items[0].issues, [
    { field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
  ]);
  assert.equal(errors.data.items[0].cod_vnd, null);
  const warned = await get(`${lines}?issue_code=DATA_INCOMPLETE&batch_ref=BATCH-A`);
  assert.deepEqual(
    warned.body.data.items.map((l: { row_number: number }) => l.row_number),
    [2]
  );
  const none = await get(`${lines}?status=VALID&batch_ref=BATCH-B`);
  assert.deepEqual(none.body.data, { import_id: uploaded[1].id, items: [], next_cursor: null });
});

test('AC-IMP-04-10 unknown or repeated parameters, bodies and undecodable ids are canonical', async () => {
  const one = `${BASE}/${uploaded[0].id}`;
  denied(await get(`${one}?merchant_id=${other}`), 400, 'VALIDATION_ERROR', 'query');
  denied(await get(`${one}/lines?status=ERROR&status=VALID`), 400, 'VALIDATION_ERROR', 'status');
  denied(await get(`${BASE}?carrier_account_id=${account}&limit=0`), 400, 'VALIDATION_ERROR');
  denied(await get(`${BASE}?limit=5`), 400, 'VALIDATION_ERROR', 'carrier_account_id');
  denied(await get(`${BASE}/%FF`), 404, 'RESOURCE_NOT_FOUND');
  denied(await get(`${BASE}/%FF/lines`), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await get(one).set('Content-Type', 'application/json').send('{"a":1}');
  denied(withBody, 400, 'VALIDATION_ERROR', 'body');
});

test('AC-IMP-04-11 sessions, grants, account scope and shops are enforced', async () => {
  const one = `${BASE}/${uploaded[0].id}`;
  denied(await get(one, null), 401, 'UNAUTHENTICATED');
  // The grant is checked before the query: an unknown parameter still answers 403.
  denied(await get(`${one}?x=1`, warehouse), 403, 'FORBIDDEN');
  denied(await get(one, scoped), 404, 'RESOURCE_NOT_FOUND');
  denied(await get(`${one}/lines`, scoped), 404, 'RESOURCE_NOT_FOUND');
  const foreign = await get(`${BASE}?carrier_account_id=${account}`, otherOwner);
  denied(foreign, 400, 'VALIDATION_ERROR', 'carrier_account_id');
  const unknown = await get(`${BASE}?carrier_account_id=${randomUUID()}`, otherOwner);
  assert.deepEqual(unknown.body.error, foreign.body.error, 'foreign and unknown look the same');
  const foreignRead = await get(one, otherOwner);
  const unknownRead = await get(`${BASE}/${randomUUID()}`, otherOwner);
  denied(foreignRead, 404, 'RESOURCE_NOT_FOUND');
  assert.deepEqual(foreignRead.body.error, unknownRead.body.error);
  denied(await get(`${one}/lines`, otherOwner), 404, 'RESOURCE_NOT_FOUND');
});

test('AC-IMP-04-12 a fractional JSONB amount or a year past 9999 is a non-retryable 500', async () => {
  const id = uploaded[0].id;
  // JSONB keeps the literal; JSON.parse would round it to 1 and show it with 200.
  await db.$executeRaw`UPDATE carrier_statement_imports
    SET batches = jsonb_set(batches, '{0,cod_total_vnd}', '1.00000000000000001'::jsonb)
    WHERE id = ${id}::uuid`;
  await db.$executeRaw`UPDATE carrier_statement_import_lines SET reported_on = DATE '10000-01-01'
    WHERE import_id = ${uploaded[1].id}::uuid AND row_number = 1`;
  try {
    for (const path of [`${BASE}/${id}`, `${BASE}?carrier_account_id=${account}`]) {
      const res = await get(path);
      denied(res, 500, 'INTERNAL_ERROR');
      assert.equal(res.body.error.retryable, false, path);
    }
    denied(await get(`${BASE}/${uploaded[1].id}/lines?limit=1`), 500, 'INTERNAL_ERROR');
  } finally {
    await db.$executeRaw`UPDATE carrier_statement_imports
      SET batches = ${JSON.stringify((uploaded[0].body as { batches: unknown }).batches)}::jsonb WHERE id = ${id}::uuid`;
    await db.$executeRaw`UPDATE carrier_statement_import_lines SET reported_on = DATE '2026-11-30'
      WHERE import_id = ${uploaded[1].id}::uuid AND row_number = 1`;
  }
});
