import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementLineDrillDownResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const FILE_SHA = 'c'.repeat(64);
let app: NestExpressApplication;
let db: PrismaService;
let ownerId: string;
let owner: string;
let accountant: string;
let warehouse: string;
let otherOwner: string;
let account: string;
let period: string;
let nextPeriod: string;
let batch: string;
let line: string;
let siblingLine: string;
let siblingBatch: string;

/** A session; non-owners act inside `carrierAccounts` and `warehouses`, all by default. */
async function session(merchant: string, role: RoleEnum, carrierAccounts = ['*']) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Batch drill-down fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: carrierAccounts,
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
  return { token, userId: user.id };
}

const openPeriod = async (start: string, end: string) =>
  (
    await db.auditPeriod.create({
      data: {
        merchant_id: shop,
        carrier_account_id: account,
        period_start: new Date(`${start}T00:00:00Z`),
        period_end: new Date(`${end}T00:00:00Z`),
        created_by: ownerId,
      },
    })
  ).id;

/** A promoted import with one staged row 7 and its settlement line in a new batch `ref`. */
async function promotedLine(ref: string, revision: number) {
  const imp = await db.carrierStatementImport.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      revision,
      status: 'STAGED',
      file_name: `${ref}-secret-name.csv`,
      file_size_bytes: 1,
      file_sha256: revision === 1 ? FILE_SHA : randomUUID().replace(/-/g, '').padEnd(64, '0'),
      storage_path: `fixture/secret/${ref}`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: 1,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: ownerId,
    },
  });
  const created = await db.settlementBatch.create({
    data: {
      merchant_id: shop,
      period_id: period,
      carrier_account_id: account,
      external_batch_ref: ref,
      carrier_reported_amount_vnd: 900_000n,
      source_import_id: imp.id,
      created_by: ownerId,
    },
  });
  await db.carrierStatementImportLine.create({
    data: {
      import_id: imp.id,
      merchant_id: shop,
      row_number: 7,
      status: 'VALID',
      raw_payload: { recipient_phone: '0900000000' },
      raw_sha256: 'd'.repeat(64),
      waybill: `${ref}-W7`,
      batch_ref: ref,
      reported_on: new Date('2026-11-05T00:00:00Z'),
      cod_vnd: 1_000_000n,
      // complete_check: a VALID row carries every component and they add up to the total.
      fee_base_vnd: 80_000n,
      fee_surcharge_vnd: 0n,
      fee_cod_vnd: 0n,
      fee_insurance_vnd: 0n,
      fee_return_vnd: 0n,
      fee_vat_vnd: 20_000n,
      fee_total_vnd: 100_000n,
    },
  });
  const stored = await db.settlementLine.create({
    data: {
      merchant_id: shop,
      settlement_batch_id: created.id,
      import_id: imp.id,
      row_number: 7,
      waybill: `${ref}-W7`,
      cod_vnd: 1_000_000n,
      fee_total_vnd: 100_000n,
    },
  });
  return { batch: created.id, line: stored.id };
}

const url = (p: string, b: string, l: string, q = '') =>
  `/api/v1/audit-periods/${p}/settlement-batches/${b}/waybills/${l}/drill-down${q}`;
const get = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(path).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, code: number, errorCode: string) {
  assert.equal(res.status, code);
  assert.equal(res.body.error.code, errorCode);
  assert.equal(res.body.data, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  const dbUrl =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = dbUrl && URL.canParse(dbUrl) ? new URL(dbUrl) : null;
  if (!parsed || !/^postgres(ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Batch drill-down Supertests require a PostgreSQL DATABASE_URL.');
  process.env.DATABASE_URL = dbUrl;
  const { AppModule } = await import('../app.module.js');
  const { PrismaService } = await import('../prisma/prisma.service.js');
  const { RbacService } = await import('../rbac/rbac.service.js');
  const fixture = await Test.createTestingModule({ imports: [AppModule] }).compile();
  app = fixture.createNestApplication<NestExpressApplication>();
  const { applyBodyParsers } = await import('../body-parsers.js');
  applyBodyParsers(app, 5 * 1024 * 1024);
  await app.init();
  db = app.get(PrismaService);
  await app.get(RbacService).ensurePlatformSeed();
  await db.merchant.createMany({
    data: [shop, other].map((id) => ({ id, code: id, name: 'Batch drill-down shop' })),
  });
  const o = await session(shop, 'OWNER');
  [owner, ownerId] = [o.token, o.userId];
  accountant = (await session(shop, 'ACCOUNTANT')).token;
  warehouse = (await session(shop, 'WAREHOUSE')).token;
  otherOwner = (await session(other, 'OWNER')).token;
  account = (
    await db.carrierAccount.create({
      data: {
        merchant_id: shop,
        carrier_code: 'GHN',
        label: `GHN ${randomUUID()}`,
        encrypted_credentials: 'fixture',
      },
    })
  ).id;
  period = await openPeriod('2026-11-01', '2026-11-15');
  nextPeriod = await openPeriod('2026-11-16', '2026-11-30');
  ({ batch, line } = await promotedLine('GHN-D1', 1));
  ({ batch: siblingBatch, line: siblingLine } = await promotedLine('GHN-D2', 2));
});

after(async () => {
  try {
    // Batches first: their source-import FK is NO ACTION, so a merchant cascade can trip it.
    if (db) await db.settlementBatch.deleteMany({ where: { merchant_id: { in: [shop, other] } } });
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

test('AC-REP-01-06 a batch line drills down to the list row, rule, staged row and file', async () => {
  const res = await get(accountant, url(period, batch, line));
  assert.equal(res.status, 200);
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const { data } = res.body as SettlementLineDrillDownResponse;
  const list = await get(
    accountant,
    `/api/v1/audit-periods/${period}/settlement-batches/${batch}/waybills`
  );
  assert.deepEqual(data.summary, list.body.data[0]);
  assert.equal(data.summary.net_vnd, 900_000);
  assert.equal(data.rule.rule_id, 'FEAT-BAT-01/D16');
  // D12: components exactly as reported on the staged row, not re-added.
  assert.deepEqual(data.rule.fee_components, {
    base_vnd: 80_000,
    surcharge_vnd: 0,
    cod_fee_vnd: 0,
    insurance_vnd: 0,
    return_vnd: 0,
    vat_vnd: 20_000,
    total_vnd: 100_000,
  });
  assert.deepEqual(
    [data.source_line.row_number, data.source_line.batch_ref, data.source_line.reported_on],
    [7, 'GHN-D1', '2026-11-05']
  );
  assert.equal(data.file.file_sha256, FILE_SHA);
  assert.deepEqual([data.file.promoted_at, data.file.raw_source_file_id], [null, null]);
  for (const hidden of ['0900000000', 'secret', 'raw_payload', 'storage_path'])
    assert.ok(!res.text.includes(hidden), hidden);
});

test('AC-REP-01-07 foreign, unchained or out-of-grant ids are one 404', async () => {
  denied(await get(otherOwner, url(period, batch, line)), 404, 'NOT_FOUND');
  denied(await get(owner, url(nextPeriod, batch, line)), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, siblingBatch, line)), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, batch, siblingLine)), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, batch, randomUUID())), 404, 'NOT_FOUND');
  const elsewhere = (await session(shop, 'ACCOUNTANT', [randomUUID()])).token;
  denied(await get(elsewhere, url(period, batch, line)), 404, 'NOT_FOUND');
  assert.equal((await get(owner, url(period, siblingBatch, siblingLine))).status, 200);
});

test('AC-REP-01-08 permission, session, query and undecodable ids', async () => {
  denied(await get(warehouse, url(period, batch, 'not-a-uuid')), 403, 'FORBIDDEN');
  denied(await get(null, url(period, batch, line)), 401, 'UNAUTHENTICATED');
  const query = await get(owner, url(period, batch, line, '?merchant_id=secret-value'));
  denied(query, 400, 'VALIDATION_ERROR');
  assert.equal(query.body.error.fields[0].field, 'query');
  assert.ok(!query.text.includes('secret-value'));
  denied(await get(owner, url(period, batch, '%FF')), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, batch, 'not-a-uuid')), 404, 'NOT_FOUND');
  // D14: the period reader drains a body sent with a read unparsed.
  const body = await get(owner, url(period, batch, line))
    .set('Content-Type', 'application/json')
    .send('{bad');
  assert.equal(body.status, 200);
});
