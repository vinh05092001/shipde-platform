import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { BankStatementImportResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const MAX_FILE_BYTES = 8 * 1024;
const PATH = '/api/v1/bank-statements/imports';
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let accountant: string;
let warehouse: string;
let otherOwner: string;

/** Private storage stand-in: the gate has no object store for this suite (D11). */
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

// Per-run transaction ids keep this suite independent of other runs on the same database.
const run = randomUUID().slice(0, 8).toUpperCase();
const HEADER =
  'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name,description';
const C1 = `FT${run}1,2026-11-30T09:15:00+07:00,1500000,CREDIT,GHN-BATCH-7,NGUYEN VAN AN,COD 0901234567`;
const D1 = `FT${run}2,2026-11-30T10:00:00Z,250000,DEBIT,,TRAN THI BINH,Tien hang`;
const CLEAN = `﻿${[HEADER, C1, D1].join('\r\n')}\r\n`;

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank statement fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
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

const body = (content: string, file_name = 'vcb-0123456789-secret.csv') => ({
  file_name,
  content_base64: Buffer.from(content, 'utf8').toString('base64'),
});
const post = (token: string | null, payload: object, correlation = randomUUID() as string) => {
  const req = request(app.getHttpServer())
    .post(PATH)
    .set('x-correlation-id', correlation)
    .set('Content-Type', 'application/json');
  const auth = token === null ? req : req.set('Authorization', `Bearer ${token}`);
  return auth.send(JSON.stringify(payload));
};
const imports = (merchant_id: string) => db.bankStatementImport.count({ where: { merchant_id } });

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
    throw new Error('[FAIL_CLOSED] Bank statement Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank statement shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  warehouse = await session(shop, 'WAREHOUSE');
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

test('AC-IMP-05-01 an accountant stages a clean statement with exact bytes, lineage and a masked audit row', async () => {
  const correlation = randomUUID();
  const res = await post(accountant, body(CLEAN), correlation);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const { data, meta } = res.body as BankStatementImportResponse;
  assert.equal(meta.correlation_id, correlation);
  assert.equal(data.status, 'STAGED');
  assert.equal(data.revision, 1);
  assert.equal(data.file_sha256, createHash('sha256').update(CLEAN).digest('hex'));
  assert.equal(data.line_count, 2);
  assert.equal(data.candidate_line_count, 1);
  assert.deepEqual(data.issues, []);
  assert.equal('storage_path' in data || 'merchant_id' in data, false);

  const stored = await db.bankStatementImport.findFirstOrThrow({
    where: { id: data.id, merchant_id: shop },
  });
  assert.deepEqual(objects.get(stored.storage_path), Buffer.from(CLEAN), 'exact bytes kept');
  const lines = await db.bankStatementImportLine.findMany({
    where: { import_id: data.id, merchant_id: shop },
    orderBy: { row_number: 'asc' },
  });
  assert.deepEqual(
    lines.map((l) => [l.row_number, l.direction, l.amount_vnd, l.posted_at?.toISOString()]),
    [
      [1, 'CREDIT', 1500000n, '2026-11-30T02:15:00.000Z'],
      [2, 'DEBIT', 250000n, '2026-11-30T10:00:00.000Z'],
    ]
  );
  assert.equal(lines[0].counterparty_name_masked, 'N*** V*** A***');
  assert.equal(lines[1].counterparty_name_masked, null);
  assert.doesNotMatch(
    JSON.stringify(lines, (_k, v) => (typeof v === 'bigint' ? `${v}` : v)),
    /NGUYEN|TRAN THI|0901234567/
  );

  const audit = await db.auditLog.findFirstOrThrow({
    where: { merchant_id: shop, entity_type: 'bank_statement_import', entity_id: data.id },
  });
  assert.equal(audit.action, 'bank_statement_import.staged');
  assert.equal(audit.reason, `correlation_id:${correlation}`);
  assert.doesNotMatch(JSON.stringify(audit.new_value), /secret|0123456789|NGUYEN|GHN-BATCH|FT/i);
});

test('AC-IMP-05-02 a statement with a bad line is BLOCKED and fully kept', async () => {
  const bad = `FT${run}3,2026-02-30T09:00:00+07:00,1.5,CREDIT,,,`;
  const res = await post(owner, body([HEADER, bad, D1.replace(`${run}2`, `${run}4`)].join('\n')));
  assert.equal(res.status, 201);
  const { data } = res.body as BankStatementImportResponse;
  assert.equal(data.status, 'BLOCKED');
  assert.equal(data.error_line_count, 1);
  assert.deepEqual(data.issues, [
    { row_number: 1, field: 'posted_at', code: 'INVALID_DATE', severity: 'BLOCKING' },
    { row_number: 1, field: 'amount_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
  ]);
  const kept = await db.bankStatementImportLine.count({ where: { import_id: data.id } });
  assert.equal(kept, 2, 'no line is dropped');
});

test('AC-IMP-05-03 malformed files and bodies are rejected and nothing is stored', async () => {
  const before = await imports(shop);
  const unknown = await post(owner, body(`${HEADER},iban\r\n${C1},VN01`));
  denied(unknown, 400, 'VALIDATION_ERROR');
  assert.deepEqual(unknown.body.error.fields, [
    { field: 'content_base64', code: 'UNKNOWN_COLUMN', message: 'Tệp không theo mẫu sao kê v1' },
  ]);
  const latin1 = {
    file_name: 'a.csv',
    content_base64: Buffer.from([0x41, 0xe9, 0x0a]).toString('base64'),
  };
  denied(await post(owner, latin1), 400, 'VALIDATION_ERROR');
  const duplicate = await request(app.getHttpServer())
    .post(PATH)
    .set('Authorization', `Bearer ${owner}`)
    .set('Content-Type', 'application/json')
    .send('{"file_name":"a.csv","content_base64":"QUJD","content_base64":"QUJD"}');
  denied(duplicate, 400, 'VALIDATION_ERROR');
  denied(await post(owner, body('x'.repeat(MAX_FILE_BYTES * 8))), 413, 'PAYLOAD_TOO_LARGE');
  denied(await post(owner, { ...body(CLEAN), merchant_id: other }), 400, 'VALIDATION_ERROR');
  assert.equal(await imports(shop), before);
});

test('AC-IMP-05-04 the same file is never imported twice; overlapping transactions are deduplicated', async () => {
  const audits = () =>
    db.auditLog.count({ where: { merchant_id: shop, entity_type: 'bank_statement_import' } });
  const auditCount = await audits();
  const before = await imports(shop);
  const again = await post(owner, body(CLEAN));
  assert.equal(again.status, 200, 'already imported by AC-IMP-05-01');
  assert.equal(again.body.data.revision, 1);
  assert.equal(await imports(shop), before);
  assert.equal(await audits(), auditCount);

  const C2 = C1.replace(`${run}1`, `${run}5`);
  const overlap = await post(owner, body([HEADER, C1, C2].join('\r\n')));
  assert.equal(overlap.status, 201);
  assert.equal(overlap.body.data.status, 'STAGED');
  assert.equal(overlap.body.data.revision, before + 1);
  assert.equal(overlap.body.data.duplicate_line_count, 1);
  assert.equal(overlap.body.data.candidate_line_count, 1);
  assert.deepEqual(overlap.body.data.issues, [
    { row_number: 1, field: 'transaction_id', code: 'DUPLICATE_TRANSACTION', severity: 'WARNING' },
  ]);

  const changed = await post(owner, body([HEADER, C1.replace('1500000', '1400000')].join('\r\n')));
  assert.equal(changed.body.data.status, 'BLOCKED');
  assert.equal(changed.body.data.issues[0].code, 'CONFLICTING_TRANSACTION');
});

test('AC-IMP-05-05 sessions, grants and shops are enforced', async () => {
  denied(await post(null, body(CLEAN)), 401, 'UNAUTHENTICATED');
  denied(await post(warehouse, body(CLEAN)), 403, 'FORBIDDEN');
  // D2: the body is read only after the guards, so a malformed body cannot pre-empt them.
  const malformed = (token: string | null) => {
    const req = request(app.getHttpServer()).post(PATH).set('Content-Type', 'application/json');
    return (token === null ? req : req.set('Authorization', `Bearer ${token}`)).send('{not json');
  };
  denied(await malformed(null), 401, 'UNAUTHENTICATED');
  denied(await malformed(warehouse), 403, 'FORBIDDEN');
  denied(await malformed(owner), 400, 'VALIDATION_ERROR');
  // Another shop never sees this shop's file or transactions: its own revision 1, no duplicate.
  const foreign = await post(otherOwner, body(CLEAN));
  assert.equal(foreign.status, 201);
  assert.equal(foreign.body.data.revision, 1);
  assert.equal(foreign.body.data.duplicate_line_count, 0);
  assert.notEqual(foreign.body.data.id, (await post(owner, body(CLEAN))).body.data.id);
  assert.equal(await imports(other), 1);
});

test('AC-IMP-05-06 a storage failure answers 503 and leaves no import behind', async () => {
  const before = await imports(shop);
  storageDown = true;
  try {
    const res = await post(owner, body(CLEAN.replace(`${run}2`, `${run}9`)));
    denied(res, 503, 'STORAGE_UNAVAILABLE');
    assert.equal(res.body.error.retryable, true);
  } finally {
    storageDown = false;
  }
  assert.equal(await imports(shop), before);
});
