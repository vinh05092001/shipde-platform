import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { CarrierStatementDuplicateDeductionsResponse } from '@shipde/contracts';
import { createValidTestConfig } from '@shipde/testkit';
import request from 'supertest';
import { createApiTestModule, isLocalTestDb } from '../../test-support/test-module';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import { APP_CONFIG } from '../config.token';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let unscoped: string;
let warehouse: string;
let otherOwner: string;
let importId: string;

/** Private storage stand-in: the gate has no object store for this suite. */
const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
// Batch B1 fees: 24600 + 20000 + 24600 = 69200; COD 300000. GH1 is deducted twice.
const L1 = 'GH1,SO-1,B1,2026-11-30,150000,22000,0,0,0,0,2600,500,300000,69200';
const L2 = 'GH2,,B1,2026-11-30,0,18000,0,0,0,0,2000,700,300000,69200';
const STATEMENT = [HEADER, L1, L2, L1].join('\r\n');

async function session(merchant: string, role: RoleEnum, carrierScopes = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Duplicate deduction fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: carrierScopes,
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

const review = (token: string | null, id = importId) => {
  const req = request(app.getHttpServer()).get(
    `/api/v1/carrier-statements/imports/${id}/duplicate-deductions`
  );
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, status: number, code: string) {
  assert.equal(res.status, status);
  assert.equal(res.body.error.code, code);
  assert.equal(res.body.data, undefined);
  assert.equal(typeof res.body.meta.correlation_id, 'string');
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
      '[FAIL_CLOSED] Duplicate deduction Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const builder = createApiTestModule({ imports: [AppModule] });
  if (isLocalTestDb()) {
    builder
      .overrideProvider(APP_CONFIG)
      .useValue(createValidTestConfig({ CARRIER_MODE: 'disabled', MALWARE_SCANNER_ENABLED: true }));
  }
  const fixture = await builder.overrideProvider(StorageService).useValue(storage).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024, 64 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Duplicate deduction shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  unscoped = await session(shop, 'ACCOUNTANT', []);
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
  const account = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHN',
      label: randomUUID(),
      encrypted_credentials: 'fixture',
      environment: 'sandbox',
    },
  });
  const staged = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({ carrier_account_id: account.id, file_name: 'ghn.csv', content: STATEMENT })
    );
  assert.equal(staged.status, 201);
  importId = staged.body.data.id;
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

test('AC-AUD-05-01 an accountant sees the repeated deduction with its line ledger', async () => {
  const res = await review(accountant);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data } = res.body as CarrierStatementDuplicateDeductionsResponse;
  assert.equal(data.import_id, importId);
  assert.equal(data.rule_version, 1);
  assert.deepEqual(
    [data.line_count, data.scanned_line_count, data.excluded_line_count, data.finding_count],
    [3, 3, 0, 2]
  );
  assert.equal(data.suspected_repeat_total_vnd, 24600);
  assert.deepEqual(
    data.findings.map((f) => [f.waybill, f.fee_component, f.kind, f.suspected_repeat_vnd]),
    [
      ['GH1', 'BASE', 'IDENTICAL_LINE', 22000],
      ['GH1', 'VAT', 'IDENTICAL_LINE', 2600],
    ]
  );
  const lines = await db.carrierStatementImportLine.findMany({
    where: { import_id: importId, merchant_id: shop },
    orderBy: { row_number: 'asc' },
  });
  assert.deepEqual(
    data.findings[0].entries.map((e) => [e.line_id, e.row_number, e.occurrence, e.raw_sha256]),
    [
      [lines[0].id, 1, 'FIRST', lines[0].raw_sha256],
      [lines[2].id, 3, 'REPEAT', lines[2].raw_sha256],
    ]
  );
  assert.equal(await db.carrierStatementImportLine.count({ where: { import_id: importId } }), 3);
});

test('AC-AUD-05-03 sessions, grants, scopes and shops are enforced', async () => {
  denied(await review(null), 401, 'UNAUTHENTICATED');
  denied(await review(warehouse), 403, 'FORBIDDEN');
  const foreign = await review(otherOwner);
  denied(foreign, 404, 'RESOURCE_NOT_FOUND');
  const outOfScope = await review(unscoped);
  denied(outOfScope, 404, 'RESOURCE_NOT_FOUND');
  const unknown = await review(owner, randomUUID());
  assert.deepEqual(foreign.body.error, unknown.body.error, 'foreign and unknown look the same');
  assert.deepEqual(outOfScope.body.error, unknown.body.error);
  denied(await review(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await review(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await review(owner).set('Content-Type', 'application/json').send('{}');
  denied(withBody, 400, 'VALIDATION_ERROR');
});
