import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { CarrierStatementImportResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const MAX_FILE_BYTES = 8 * 1024;
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouse: string;
let otherOwner: string;
let account: string;

/** Private storage stand-in: the gate has no object store for this suite (D12). */
const objects = new Map<string, Buffer>();
let storageDown = false;
const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string, body: Buffer) => {
    if (storageDown) throw new Error('storage down');
    objects.set(`s3://test-bucket/${key}`, Buffer.from(body));
    return `s3://test-bucket/${key}`;
  },
  discardObject: async (path: string) => objects.delete(path) || true,
};

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const L1 = 'GH123,SO-1,BATCH-SECRET-7,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,BATCH-SECRET-7,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
const CLEAN = [HEADER, L1, L2].join('\r\n');

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Statement import fixture',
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

const post = (token: string | null, payload: object, correlation = randomUUID() as string) => {
  const req = request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('x-correlation-id', correlation)
    .set('Content-Type', 'application/json');
  const auth = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return auth.send(JSON.stringify(payload));
};
const body = (content: string, carrier_account_id = account) => ({
  carrier_account_id,
  file_name: 'ghn-secret-name.csv',
  content,
});
const imports = (merchant_id: string) =>
  db.carrierStatementImport.count({ where: { merchant_id } });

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
      '[FAIL_CLOSED] Carrier statement Supertests require a PostgreSQL DATABASE_URL.'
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
  applyBodyParsers(app, 5 * 1024 * 1024, MAX_FILE_BYTES);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Statement import shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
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
    if (db) {
      await db.settlementBatch.deleteMany({ where: { merchant_id: shop } });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-IMP-04-01 an accountant stages a clean statement with lineage and a masked audit row', async () => {
  const correlation = randomUUID();
  const res = await post(accountant, body(CLEAN), correlation);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const { data, meta } = res.body as CarrierStatementImportResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.status, 'STAGED');
  assert.equal(data.revision, 1);
  assert.equal(data.file_sha256, createHash('sha256').update(CLEAN).digest('hex'));
  assert.deepEqual(data.batches[0], {
    batch_ref: 'BATCH-SECRET-7',
    line_count: 2,
    cod_total_vnd: 150000,
    fee_total_vnd: 48950,
    declared_cod_total_vnd: 150000,
    declared_fee_total_vnd: 48950,
    control_status: 'MATCHED',
  });
  assert.deepEqual(data.issues, []);
  assert.equal('storage_path' in data || 'merchant_id' in data, false);

  const stored = await db.carrierStatementImport.findFirstOrThrow({
    where: { id: data.id, merchant_id: shop },
  });
  assert.deepEqual(objects.get(stored.storage_path), Buffer.from(CLEAN), 'exact bytes kept');
  const lines = await db.carrierStatementImportLine.findMany({
    where: { import_id: data.id, merchant_id: shop },
    orderBy: { row_number: 'asc' },
  });
  assert.deepEqual(
    lines.map((l) => [l.row_number, l.waybill, l.fee_total_vnd, l.cod_vnd]),
    [
      [1, 'GH123', 28600n, 150000n],
      [2, 'GH124', 20350n, 0n],
    ]
  );
  assert.equal((lines[0].raw_payload as Record<string, string>).source_order_id, 'SO-1');
  assert.match(lines[0].raw_sha256, /^[0-9a-f]{64}$/);

  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'carrier_statement_import', entity_id: data.id },
  });
  assert.equal(audit.action, 'carrier_statement_import.staged');
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /secret|GH123|SO-1/i);
});

test('AC-IMP-04-02 a statement with bad lines or unmatched totals is BLOCKED and fully kept', async () => {
  const content = [HEADER, L1.replace('150000,22000', '1.5,22000'), L2, L2].join('\r\n');
  const res = await post(owner, body(content));
  assert.equal(res.status, 201);
  const { data } = res.body as CarrierStatementImportResponse;
  assert.equal(data.status, 'BLOCKED');
  assert.equal(data.line_count, 3);
  assert.equal(data.error_line_count, 1);
  assert.equal(data.warning_line_count, 1);
  assert.equal(data.batches[0].control_status, 'UNVERIFIABLE');
  assert.deepEqual(data.issues, [
    { row_number: 1, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
    { row_number: 3, field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' },
  ]);
  assert.equal(data.issues_truncated, false);
  const kept = await db.carrierStatementImportLine.count({ where: { import_id: data.id } });
  assert.equal(kept, 3, 'no line is dropped');
});

test('AC-IMP-04-03 malformed files and bodies are rejected and nothing is stored', async () => {
  const before = await imports(shop);
  const unknown = await post(owner, body(`${HEADER},vat_extra_vnd\r\n${L1},1`));
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.deepEqual(
    unknown.body.error.fields.map((f: { code: string }) => f.code),
    ['UNKNOWN_COLUMN']
  );
  const duplicate = await request(app.getHttpServer())
    .post('/api/v1/carrier-statements/imports')
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send(`{"carrier_account_id":"${account}","file_name":"a.csv","content":"x","content":"y"}`);
  denied(duplicate, 400, 'VALIDATION_ERROR');
  const large = await post(owner, body('x'.repeat(MAX_FILE_BYTES * 2 + 70 * 1024)));
  denied(large, 413, 'PAYLOAD_TOO_LARGE');
  denied(await post(owner, { ...body(CLEAN), merchant_id: other }), 400, 'VALIDATION_ERROR');
  assert.equal(await imports(shop), before);
});

test('AC-IMP-04-04 the same file is never imported twice; a new file is the next revision', async () => {
  const first = await post(owner, body(CLEAN));
  assert.equal(first.status, 200, 'already imported by AC-IMP-04-01');
  assert.equal(first.body.data.revision, 1);
  const audits = () =>
    db.auditLog.count({ where: { merchant_id: shop, entity_type: 'carrier_statement_import' } });
  const auditCount = await audits();
  const before = await imports(shop);
  const again = await post(accountant, body(CLEAN));
  assert.equal(again.status, 200);
  assert.equal(again.body.data.id, first.body.data.id);
  assert.equal(await imports(shop), before);
  assert.equal(await audits(), auditCount);
  const next = await post(owner, body(`${CLEAN}\r\n`.replace(/GH124/, 'GH125')));
  assert.equal(next.status, 201);
  assert.equal(next.body.data.revision, before + 1);
});

test('AC-IMP-04-05 sessions, grants and shops are enforced', async () => {
  denied(await post(null, body(CLEAN)), 401, 'UNAUTHENTICATED');
  denied(await post(warehouse, body(CLEAN)), 403, 'FORBIDDEN');
  const foreign = await post(otherOwner, body(CLEAN));
  denied(foreign, 400, 'VALIDATION_ERROR');
  assert.deepEqual(foreign.body.error.fields, [
    { field: 'carrier_account_id', code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
  const missing = await post(otherOwner, body(CLEAN, randomUUID()));
  assert.deepEqual(missing.body.error, foreign.body.error, 'foreign and unknown look the same');
  assert.equal(await imports(other), 0);
});

test('AC-IMP-04-06 a storage failure answers 503 and leaves no import behind', async () => {
  const before = await imports(shop);
  storageDown = true;
  try {
    const res = await post(owner, body(CLEAN.replace('GH123', 'GH999')));
    denied(res, 503, 'STORAGE_UNAVAILABLE');
    assert.equal(res.body.error.retryable, true);
  } finally {
    storageDown = false;
  }
  assert.equal(await imports(shop), before);
});

test('AC-MIS-02-19 promotion evaluates the scoped delivered waybill after commit', async () => {
  const tracking = `MIS02-${randomUUID().slice(0, 8).toUpperCase()}`;
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: tracking,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Test',
      recipient_address: 'Test',
      created_at: new Date('2026-11-28T03:00:00Z'),
    },
  });
  const shipment = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: tracking,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: tracking,
      current_status: 'DELIVERED',
      delivered_at: new Date('2026-11-30T03:00:00Z'),
    },
  });
  const staged = await post(accountant, body(CLEAN.replace('GH123', tracking))).expect(201);
  const { data } = staged.body as CarrierStatementImportResponse;
  const period = await db.auditPeriod.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      period_start: new Date('2026-11-01Z'),
      period_end: new Date('2026-11-30Z'),
      created_by: data.created_by,
    },
  });
  const where = { merchant_id: shop, shipment_id: shipment.id };
  assert.equal(await db.missingStatementEvaluation.count({ where }), 0);

  const promote = () =>
    request(app.getHttpServer())
      .post(`/api/v1/carrier-statements/imports/${data.id}/promotion`)
      .set('Authorization', `Bearer ${accountant}`)
      .send({ period_id: period.id });
  const created = await promote().expect(201);
  assert.equal(created.body.data.import_id, data.id);
  assert.equal(created.body.data.period_id, period.id);
  let evaluation = await db.missingStatementEvaluation.findFirst({ where });
  const deadline = Date.now() + 4_000;
  while (!evaluation && Date.now() < deadline) {
    await delay(25);
    evaluation = await db.missingStatementEvaluation.findFirst({ where });
  }
  assert.ok(evaluation, 'the promotion must start evaluation before the scheduled scan');
  assert.equal(evaluation.sequence, 1);
  assert.equal(evaluation.outcome, 'DATA_INCOMPLETE');
  assert.equal(evaluation.has_statement_line, false, 'promotion does not commit a waybill match');
  const replay = await promote().expect(200);
  assert.deepEqual(replay.body.data, created.body.data);
  assert.equal(await db.missingStatementEvaluation.count({ where }), 1);
});
