import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { CarrierStatementValidationResponse } from '@shipde/contracts';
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

const read = (token: string | null, id: string) => {
  const req = request(app.getHttpServer()).get(
    `/api/v1/carrier-statements/imports/${id}/validation`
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
    throw new Error('[FAIL_CLOSED] Statement validation Supertests require a PostgreSQL URL.');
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

test('AC-IMP-02-01 a STAGED statement with warnings only reads as promotable', async () => {
  const content = [HEADER, L1, '', L2.replace(',1200,', ',,')].join('\r\n');
  const id = await upload(content);
  const correlation = randomUUID();
  const res = await read(owner, id).set('x-correlation-id', correlation);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.equal(res.headers.etag, undefined);
  const { data, meta } = res.body as CarrierStatementValidationResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.import_id, id);
  assert.equal(data.status, 'STAGED');
  assert.equal(data.promotable, true);
  assert.deepEqual(data.lines, {
    declared: 2,
    stored: 2,
    valid: 1,
    warning: 1,
    error: 0,
    blank_rows_skipped: 1,
    accounted: true,
  });
  assert.deepEqual(data.non_blocking, { line_count: 1, issue_count: 1 });
  assert.deepEqual(data.issues[0].first_rows, [3]);
});

test('AC-IMP-02-02 a BLOCKED statement separates blocking from non-blocking issues', async () => {
  const content = [HEADER, L1.replace(',150000,22000', ',1.5,22000'), L2, L2].join('\r\n');
  const id = await upload(content);
  const { data } = (await read(owner, id)).body as CarrierStatementValidationResponse;
  assert.equal(data.status, 'BLOCKED');
  assert.equal(data.promotable, false);
  assert.deepEqual(data.blocking_reasons, ['LINE_ERRORS', 'BATCH_UNVERIFIABLE']);
  assert.deepEqual(data.blocking, { line_count: 1, issue_count: 1 });
  assert.deepEqual(data.non_blocking, { line_count: 1, issue_count: 1 });
  assert.deepEqual(
    data.issues.map((i) => [i.severity, i.field, i.code, i.first_rows]),
    [
      ['BLOCKING', 'cod_vnd', 'INVALID_AMOUNT', [1]],
      ['WARNING', 'waybill', 'DUPLICATE_WAYBILL', [3]],
    ]
  );
  assert.equal(data.lines.accounted, true);
});

test('AC-IMP-02-03 a stored line that disappears is reported, never hidden', async () => {
  const id = await upload([HEADER, L1, L2.replace('GH124', 'GH777')].join('\r\n'));
  await db.carrierStatementImportLine.deleteMany({
    where: { import_id: id, merchant_id: shop, row_number: 2 },
  });
  const { data } = (await read(owner, id)).body as CarrierStatementValidationResponse;
  assert.equal(data.status, 'STAGED');
  assert.equal(data.lines.accounted, false);
  assert.deepEqual(data.blocking_reasons, ['LINES_UNACCOUNTED']);
  assert.equal(data.promotable, false);
});

test('AC-IMP-02-03/04 a missing batch record or an emptied WARNING line fails closed', async () => {
  const one = L1.replace('GH123', 'GH901').replace('150000,48950', '150000,28600');
  const noBatch = await upload([HEADER, one].join('\r\n'));
  await db.carrierStatementImport.update({ where: { id: noBatch }, data: { batches: [] } });
  // Round 8: losing lines cannot remove the record of a stored reference: no D3, 500.
  denied(await read(owner, noBatch), 500, 'INTERNAL_ERROR');

  const warned = await upload(
    [HEADER, one.replace('GH901', 'GH902').replace(',500,', ',,')].join('\n')
  );
  const where = { import_id: warned, merchant_id: shop };
  await db.carrierStatementImportLine.updateMany({ where, data: { issues: [] } });
  // Round 7: the writer stores an issue-free line as NULL and derives VALID for it (D6, 500).
  denied(await read(owner, warned), 500, 'INTERNAL_ERROR');
});

// Round 6/7: derived values other than the writer's own rules give fail closed (D6, 500).
test('AC-IMP-02-04 derived stored values other than the writer derives fail closed with 500', async () => {
  const one = L1.replace('GH123', 'GH910').replace('150000,48950', '150000,28600');
  const lines = (id: string) => ({ where: { import_id: id, merchant_id: shop } });
  // The round 6 repro: one WARNING line, a null declared total stored as MISMATCH, BLOCKED.
  const repro = await upload([HEADER, one.replace(',500,', ',,')].join('\r\n'));
  const { batches } = await db.carrierStatementImport.findUniqueOrThrow({ where: { id: repro } });
  const [b] = batches as Array<Record<string, unknown>>;
  const nulled = [{ ...b, declared_cod_total_vnd: null, control_status: 'MISMATCH' }];
  const data = { status: 'BLOCKED', batches: nulled };
  await db.carrierStatementImport.update({ where: { id: repro }, data });
  denied(await read(owner, repro), 500, 'INTERNAL_ERROR');
  // A MATCHED batch whose stored line COD no longer sums to its total.
  const sum = await upload([HEADER, one.replace('GH910', 'GH911')].join('\r\n'));
  await db.carrierStatementImportLine.updateMany({ ...lines(sum), data: { cod_vnd: 1n } });
  denied(await read(owner, sum), 500, 'INTERNAL_ERROR');
  // An ERROR line (extra cell) restated as WARNING, with the header counts moved along.
  const err = await upload([HEADER, `${one.replace('GH910', 'GH912')},extra`].join('\r\n'));
  await db.carrierStatementImportLine.updateMany({ ...lines(err), data: { status: 'WARNING' } });
  const counts = { error_line_count: 0, warning_line_count: 1 };
  await db.carrierStatementImport.update({ where: { id: err }, data: counts });
  denied(await read(owner, err), 500, 'INTERNAL_ERROR');
  // Round 7 repro: an UNVERIFIABLE batch whose only issue is REQUIRED on waybill gets a null
  // declared COD total without the first line's REQUIRED on batch_total_cod_vnd (round 8).
  const r7 = await upload([HEADER, one.replace('GH910,SO-1', ',SO-R7')].join('\r\n'));
  const stored = await db.carrierStatementImport.findUniqueOrThrow({ where: { id: r7 } });
  const [rec] = stored.batches as Array<Record<string, unknown>>;
  const nulledCod = [{ ...rec, declared_cod_total_vnd: null }];
  await db.carrierStatementImport.update({ where: { id: r7 }, data: { batches: nulledCod } });
  denied(await read(owner, r7), 500, 'INTERNAL_ERROR');
});

test('AC-IMP-02-04 a stored issue field that is not a JSON string fails closed with 500', async () => {
  const one = L1.replace('GH123', 'GH903').replace('150000,48950', '150000,28600');
  const id = await upload([HEADER, one.replace(',500,', ',,')].join('\r\n'));
  await db.carrierStatementImportLine.updateMany({
    where: { import_id: id, merchant_id: shop },
    data: { issues: [{ severity: 'WARNING', field: 123, code: true }] },
  });
  denied(await read(owner, id), 500, 'INTERNAL_ERROR');
});

test('AC-IMP-02-04 a batch record missing its totals or issues that are not an array fail closed with 500', async () => {
  const one = L1.replace('GH123', 'GH904').replace('150000,48950', '150000,28600');
  const id = await upload([HEADER, one].join('\r\n'));
  await db.carrierStatementImport.update({
    where: { id },
    data: { batches: [{ batch_ref: 'B1', line_count: 1, control_status: 'MATCHED' }] },
  });
  denied(await read(owner, id), 500, 'INTERNAL_ERROR');

  const warned = await upload(
    [HEADER, one.replace('GH904', 'GH905').replace(',500,', ',,')].join('\r\n')
  );
  await db.carrierStatementImportLine.updateMany({
    where: { import_id: warned, merchant_id: shop },
    data: { issues: { severity: 'WARNING', field: 'charged_weight_g', code: 'DATA_INCOMPLETE' } },
  });
  denied(await read(owner, warned), 500, 'INTERNAL_ERROR');
});

// FEAT-IMP-04 CHECKs refuse an unknown status, a negative count and an empty or (VALID) NULL
// reference (unit cases only); these values the database accepts must still end as 500 (D6).
test('AC-IMP-02-04 stored values the database allows but the importer never writes fail closed', async () => {
  const one = L1.replace('GH123', 'GH906').replace('150000,48950', '150000,28600');
  const huge = await upload([HEADER, one].join('\r\n'));
  await db.carrierStatementImport.update({ where: { id: huge }, data: { line_count: 50_000 } });
  denied(await read(owner, huge), 500, 'INTERNAL_ERROR');
  // Round 5: `bad ref` on the line and the batch record of a STAGED import.
  const bad = await upload([HEADER, one.replace('GH906', 'GH907')].join('\r\n'));
  const stored = await db.carrierStatementImport.findUniqueOrThrow({ where: { id: bad } });
  const batches = (stored.batches as Array<Record<string, unknown>>).map((b) => ({
    ...b,
    batch_ref: 'bad ref',
  }));
  await db.carrierStatementImport.update({ where: { id: bad }, data: { batches } });
  const badLines = { import_id: bad, merchant_id: shop };
  await db.carrierStatementImportLine.updateMany({
    where: badLines,
    data: { batch_ref: 'bad ref' },
  });
  denied(await read(owner, bad), 500, 'INTERNAL_ERROR');
  // Round 4 shape: a malformed reference together with a lost line still fails closed.
  const two = [L1.replace('GH123', 'GH908'), L2.replace('GH124', 'GH909')];
  const lost = await upload([HEADER, ...two].join('\r\n'));
  const lines = { import_id: lost, merchant_id: shop };
  const [first] = await db.carrierStatementImportLine.findMany({ where: lines, take: 1 });
  await db.carrierStatementImportLine.delete({ where: { id: first.id } });
  await db.carrierStatementImportLine.updateMany({ where: lines, data: { batch_ref: 'bad ref' } });
  denied(await read(owner, lost), 500, 'INTERNAL_ERROR');
});

test('AC-IMP-02-05 sessions, grants, shops and malformed requests get canonical errors', async () => {
  const id = await upload([HEADER, L1.replace('GH123', 'GH555')].join('\r\n'));
  denied(await read(null, id), 401, 'UNAUTHENTICATED');
  denied(await read(warehouse, id), 403, 'FORBIDDEN');
  const foreign = await read(otherOwner, id);
  denied(foreign, 404, 'RESOURCE_NOT_FOUND');
  const unknown = await read(otherOwner, randomUUID());
  assert.deepEqual(unknown.body.error, foreign.body.error, 'foreign and unknown look the same');
  denied(await read(null, '%FF'), 401, 'UNAUTHENTICATED');
  const malformed = await read(owner, '%FF');
  denied(malformed, 404, 'RESOURCE_NOT_FOUND');
  assert.doesNotMatch(malformed.text, /%FF/i);
  denied(await read(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  const withBody = await read(owner, id).set('Content-Type', 'application/json').send('{"a":1}');
  denied(withBody, 400, 'VALIDATION_ERROR');
});
