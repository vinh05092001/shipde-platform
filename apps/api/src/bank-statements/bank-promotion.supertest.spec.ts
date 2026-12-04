import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { BankStatementPromotionResponse } from '@shipde/contracts';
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
let warehouse: string;
let otherOwner: string;

const storage = {
  objectPath: (key: string) => `s3://test-bucket/${key}`,
  putObject: async (key: string) => `s3://test-bucket/${key}`,
  discardObject: async () => true,
};

// Per-run transaction ids keep this suite independent of other runs.
const run = randomUUID().slice(0, 8).toUpperCase();
const HEADER = 'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name';
const line = (id: string, direction: string, amount = 121400, name = 'Nguyen Van An') =>
  `FT${run}${id},2026-12-01T09:00:00+07:00,${amount},${direction},GHN-${run},${name}`;
const csv = (lines: string[]) => [HEADER, ...lines].join('\r\n');

async function session(merchant: string, role: RoleEnum) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Bank promotion fixture',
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

async function upload(token: string, content: string, status = 'STAGED') {
  const res = await request(app.getHttpServer())
    .post('/api/v1/bank-statements/imports')
    .set('Authorization', `Bearer ${token}`)
    .set('Content-Type', 'application/json')
    .send(
      JSON.stringify({
        file_name: 'bank.csv',
        content_base64: Buffer.from(content).toString('base64'),
      })
    );
  assert.equal(res.status, 201);
  assert.equal(res.body.data.status, status);
  return res.body.data as { id: string; created_by: string };
}

const promote = (token: string | null, importId: string) => {
  const req = request(app.getHttpServer())
    .post(`/api/v1/bank-statements/imports/${importId}/promotion`)
    .set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};
const transactions = (merchant: string) =>
  db.bankTransaction.findMany({ where: { merchant_id: merchant }, orderBy: { row_number: 'asc' } });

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
    throw new Error('[FAIL_CLOSED] Bank promotion Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Bank promotion shop' })),
  });
  owner = await session(shop, 'OWNER');
  accountant = await session(shop, 'ACCOUNTANT');
  warehouse = await session(shop, 'WAREHOUSE');
  otherOwner = await session(other, 'OWNER');
});

after(async () => {
  try {
    if (db) {
      // Raw files are immutable outside the approved purge flag (IMP-01), and promotions hold
      // them with NO ACTION, so promotions and raw files go first in one purge transaction.
      const where = { merchant_id: { in: [shop, other] } };
      await db.$transaction(async (tx) => {
        await tx.$queryRawUnsafe(`SELECT set_config('shipde.raw_import_purge', 'on', true)`);
        await tx.bankStatementPromotion.deleteMany({ where });
        await tx.rawSourceFile.deleteMany({ where });
      });
      await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
    }
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

const SHARED = csv([
  line('1', 'CREDIT'),
  line('2', 'DEBIT', 50000, 'Tran Thi B'),
  line('1', 'CREDIT'),
]);

test('AC-IMP-05-13/14 a STAGED import is promoted once, with lineage and the raw file', async () => {
  const statement = await upload(accountant, SHARED);
  const raw = await db.rawSourceFile.create({
    data: {
      merchant_id: shop,
      source_type: 'BANK_STATEMENT',
      file_name: 'bank.csv',
      content_type: 'text/csv',
      size_bytes: Buffer.byteLength(SHARED),
      sha256: createHash('sha256').update(SHARED).digest('hex'),
      storage_path: 's3://test-bucket/raw/bank.csv',
      uploaded_by_user_id: statement.created_by,
    },
  });
  const res = await promote(accountant, statement.id);
  assert.equal(res.status, 201);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const { data } = res.body as BankStatementPromotionResponse;
  assert.deepEqual(
    { ...data, promoted_at: typeof data.promoted_at },
    {
      import_id: statement.id,
      revision: 1,
      raw_source_file_id: raw.id,
      transaction_count: 2,
      credit_transaction_count: 1,
      debit_transaction_count: 1,
      duplicate_line_count: 1,
      promoted_by: statement.created_by,
      promoted_at: 'string',
    }
  );
  const rows = await transactions(shop);
  assert.deepEqual(
    rows.map((r) => [
      r.transaction_id,
      r.row_number,
      r.direction,
      r.amount_vnd,
      r.transfer_reference,
    ]),
    [
      [`FT${run}1`, 1, 'CREDIT', 121400n, `GHN-${run}`],
      [`FT${run}2`, 2, 'DEBIT', 50000n, `GHN-${run}`],
    ]
  );
  assert.equal(rows[0].counterparty_name_masked, 'N*** V*** A***');
  assert.equal(rows[1].counterparty_name_masked, null);
  assert.equal(rows[0].posted_at.toISOString(), '2026-12-01T02:00:00.000Z');
  const stored = await db.bankStatementImport.findUniqueOrThrow({ where: { id: statement.id } });
  assert.equal(stored.status, 'STAGED');
  const audits = () =>
    db.auditLog.findMany({
      where: { merchant_id: shop, action: 'bank_statement_import.promoted' },
    });
  assert.equal((await audits()).length, 1);
  assert.ok(!JSON.stringify(await audits()).includes(`FT${run}`));

  const replay = await promote(owner, statement.id);
  assert.equal(replay.status, 200);
  assert.deepEqual(replay.body.data, data);
  assert.equal((await transactions(shop)).length, 2);
  assert.equal((await audits()).length, 1);
});

test('AC-IMP-05-15 BLOCKED imports and already promoted transactions write nothing', async () => {
  const blocked = await upload(owner, csv([line('9', 'CREDIT', 0)]), 'BLOCKED');
  denied(await promote(owner, blocked.id), 409, 'IMPORT_NOT_STAGED');
  // A transaction this shop already holds, attached to the first promotion's duplicate line.
  const fresh = await upload(owner, csv([line('7', 'CREDIT'), line('8', 'CREDIT')]));
  const first = await db.bankStatementPromotion.findFirstOrThrow({ where: { merchant_id: shop } });
  const dup = await db.bankStatementImportLine.findFirstOrThrow({
    where: { import_id: first.import_id, is_duplicate: true },
  });
  await db.bankTransaction.create({
    data: {
      merchant_id: shop,
      transaction_id: `FT${run}8`,
      posted_at: new Date(),
      amount_vnd: 1n,
      direction: 'CREDIT',
      canonical_sha256: 'b'.repeat(64),
      import_id: first.import_id,
      line_id: dup.id,
      row_number: dup.row_number,
      promoted_at: new Date(),
    },
  });
  const before = (await transactions(shop)).length;
  denied(await promote(owner, fresh.id), 409, 'TRANSACTION_ALREADY_PROMOTED');
  assert.equal((await transactions(shop)).length, before);
  assert.equal(await db.bankStatementPromotion.count({ where: { import_id: fresh.id } }), 0);
});

test('AC-IMP-05-16 session, grant, shop and id checks; a body is refused unread', async () => {
  const statement = await upload(owner, csv([line('5', 'CREDIT')]));
  denied(await promote(null, statement.id), 401, 'UNAUTHENTICATED');
  denied(await promote(warehouse, statement.id), 403, 'FORBIDDEN');
  denied(await promote(otherOwner, statement.id), 404, 'RESOURCE_NOT_FOUND');
  denied(await promote(owner, randomUUID()), 404, 'RESOURCE_NOT_FOUND');
  denied(await promote(owner, 'not-a-uuid'), 404, 'RESOURCE_NOT_FOUND');
  denied(await promote(owner, '%FF'), 404, 'RESOURCE_NOT_FOUND');
  denied(await promote(null, '%FF'), 401, 'UNAUTHENTICATED');
  const body = await promote(owner, statement.id)
    .set('Content-Type', 'application/json')
    .send('{}');
  denied(body, 400, 'VALIDATION_ERROR');
  assert.equal(await db.bankStatementPromotion.count({ where: { import_id: statement.id } }), 0);
});

test('AC-IMP-05-17 another shop promotes the same transaction ids into its own transactions', async () => {
  const statement = await upload(otherOwner, SHARED);
  const res = await promote(otherOwner, statement.id);
  assert.equal(res.status, 201);
  assert.equal(res.body.data.raw_source_file_id, null);
  assert.deepEqual(
    (await transactions(other)).map((r) => r.transaction_id),
    [`FT${run}1`, `FT${run}2`]
  );
});
