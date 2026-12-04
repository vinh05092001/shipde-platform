import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { SettlementBatchWaybillListResponse } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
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
let promoted: string;
let manual: string;
/** Imports are unique per (shop, account, revision), so each fixture import takes the next one. */
let importRevision = 0;

/** A session; non-owners act inside `carrierAccounts` and `warehouses` (D18), all by default. */
async function session(
  merchant: string,
  role: RoleEnum,
  carrierAccounts = ['*'],
  warehouses = ['*']
) {
  const user = await db.user.create({
    data: {
      merchant_id: merchant,
      full_name: 'Batch waybill fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: warehouses,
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

/** A batch with settlement lines as FEAT-IMP-04 promotion writes them: [row, cod, fee] each. */
async function batchWithLines(
  ref: string,
  amount: number,
  lines: [number, number, number][],
  statedCount: number | null = null
) {
  const imp = await db.carrierStatementImport.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      revision: ++importRevision,
      status: 'STAGED',
      file_name: `${ref}.csv`,
      file_size_bytes: 1,
      file_sha256: randomUUID().replace(/-/g, '').padEnd(64, '0'),
      storage_path: `fixture/${ref}`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: lines.length,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: ownerId,
    },
  });
  const batch = await db.settlementBatch.create({
    data: {
      merchant_id: shop,
      period_id: period,
      carrier_account_id: account,
      external_batch_ref: ref,
      carrier_reported_amount_vnd: BigInt(amount),
      carrier_reported_waybill_count: statedCount,
      source_import_id: imp.id,
      created_by: ownerId,
    },
  });
  for (const [row, cod, fee] of lines) {
    await db.carrierStatementImportLine.create({
      data: {
        import_id: imp.id,
        merchant_id: shop,
        row_number: row,
        status: 'VALID',
        raw_payload: {},
        raw_sha256: '0'.repeat(64),
        waybill: `${ref}-W${row}`,
        batch_ref: ref,
        reported_on: new Date('2026-11-05T00:00:00Z'),
        cod_vnd: BigInt(cod),
        fee_base_vnd: BigInt(fee),
        fee_surcharge_vnd: 0n,
        fee_cod_vnd: 0n,
        fee_insurance_vnd: 0n,
        fee_return_vnd: 0n,
        fee_vat_vnd: 0n,
        fee_total_vnd: BigInt(fee),
      },
    });
    await db.settlementLine.create({
      data: {
        merchant_id: shop,
        settlement_batch_id: batch.id,
        import_id: imp.id,
        row_number: row,
        waybill: `${ref}-W${row}`,
        cod_vnd: BigInt(cod),
        fee_total_vnd: BigInt(fee),
      },
    });
  }
  return batch.id;
}

const url = (p: string, b: string, q = '') =>
  `/api/v1/audit-periods/${p}/settlement-batches/${b}/waybills${q}`;
const get = (token: string | null, path: string) => {
  const req = request(app.getHttpServer()).get(path).set('x-correlation-id', randomUUID());
  return token === null ? req : req.set('Authorization', `Bearer ${token}`);
};

function denied(res: request.Response, code: number, errorCode: string) {
  assert.equal(res.status, code);
  assert.equal(res.body.error.code, errorCode);
  assert.equal(res.body.data, undefined);
  assert.equal(res.body.totals, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
}

before(async () => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'.
  const dbUrl =
    previousUrl?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = dbUrl && URL.canParse(dbUrl) ? new URL(dbUrl) : null;
  if (!parsed || !/^postgres(ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error('[FAIL_CLOSED] Batch waybill Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'Batch waybill shop' })),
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
  promoted = await batchWithLines('GHN-W1', 2_700_000, [
    [3, 500_000, 700_000],
    [1, 1_000_000, 100_000],
    [2, 2_000_000, 0],
  ]);
  manual = (
    await db.settlementBatch.create({
      data: {
        merchant_id: shop,
        period_id: period,
        carrier_account_id: account,
        external_batch_ref: 'GHN-HAND',
        carrier_reported_amount_vnd: 0n,
        created_by: ownerId,
      },
    })
  ).id;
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

test('AC-BAT-01-11 member waybills come paged in statement-row order with per-line net', async () => {
  const res = await get(accountant, url(period, promoted, '?page=1&page_size=2'));
  assert.equal(res.status, 200);
  assert.equal(res.headers.etag, undefined);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  const body = res.body as SettlementBatchWaybillListResponse;
  assert.deepEqual(
    body.data.map((l) => [l.row_number, l.waybill, l.cod_vnd, l.fee_total_vnd, l.net_vnd]),
    [
      [1, 'GHN-W1-W1', 1_000_000, 100_000, 900_000],
      [2, 'GHN-W1-W2', 2_000_000, 0, 2_000_000],
    ]
  );
  assert.deepEqual([body.meta.page, body.meta.page_size], [1, 2]);
  const last = (await get(owner, url(period, promoted, '?page=2&page_size=2'))).body;
  assert.deepEqual(
    last.data.map((l: { net_vnd: number }) => l.net_vnd),
    [-200_000]
  );
  denied(await get(owner, url(period, promoted, '?page_size=201')), 400, 'VALIDATION_ERROR');
  denied(await get(owner, url(period, promoted, '?page=0')), 400, 'VALIDATION_ERROR');
});

test('AC-BAT-01-12 whole-batch totals and the MATCHED, MISMATCH and NO_LINES flags', async () => {
  for (const page of [1, 2, 3]) {
    const body = (await get(owner, url(period, promoted, `?page=${page}&page_size=1`))).body;
    assert.deepEqual(body.totals, {
      line_count: 3,
      cod_vnd: 3_500_000,
      fee_total_vnd: 800_000,
      net_vnd: 2_700_000,
      carrier_reported_amount_vnd: 2_700_000,
      difference_vnd: 0,
      control_status: 'MATCHED',
      carrier_reported_waybill_count: null,
      waybill_count_status: 'NOT_STATED',
    });
  }
  const drifted = await batchWithLines('GHN-W2', 1_000_000, [[1, 900_000, 0]]);
  const short = (await get(owner, url(period, drifted))).body;
  assert.equal(short.totals.control_status, 'MISMATCH');
  assert.equal(short.totals.difference_vnd, -100_000);
  const hand = (await get(owner, url(period, manual))).body;
  assert.deepEqual(hand.data, []);
  assert.equal(hand.totals.control_status, 'NO_LINES');
  assert.equal(hand.totals.line_count, 0);
});

test('AC-BAT-01-13 foreign, wrong-period, malformed or out-of-grant ids are 404; no grant is 403', async () => {
  denied(await get(otherOwner, url(period, promoted)), 404, 'NOT_FOUND');
  denied(await get(owner, url(nextPeriod, promoted)), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, randomUUID())), 404, 'NOT_FOUND');
  denied(await get(owner, url('not-a-uuid', promoted)), 404, 'NOT_FOUND');
  denied(await get(owner, url(period, 'not-a-uuid')), 404, 'NOT_FOUND');
  const elsewhere = await db.carrierAccount.create({
    data: {
      merchant_id: shop,
      carrier_code: 'GHTK',
      label: `GHTK ${randomUUID()}`,
      encrypted_credentials: 'fixture',
    },
  });
  const otherAccount = (await session(shop, 'ACCOUNTANT', [elsewhere.id])).token;
  const otherWarehouse = (await session(shop, 'ACCOUNTANT', ['*'], ['WH-NOT-THIS'])).token;
  for (const token of [otherAccount, otherWarehouse])
    denied(await get(token, url(period, promoted)), 404, 'NOT_FOUND');
  denied(await get(warehouse, url(period, promoted)), 403, 'FORBIDDEN');
  denied(await get(null, url(period, promoted)), 401, 'UNAUTHENTICATED');
  const granted = (await session(shop, 'ACCOUNTANT', [account])).token;
  assert.equal((await get(granted, url(period, promoted))).status, 200);
});

test('AC-BAT-01-15 the stated waybill count is compared with the member line count', async () => {
  const counted = await batchWithLines(
    'GHN-W3',
    300_000,
    [
      [1, 100_000, 0],
      [2, 200_000, 0],
    ],
    3
  );
  const totals = (await get(owner, url(period, counted))).body.totals;
  assert.deepEqual(
    [totals.line_count, totals.carrier_reported_waybill_count, totals.waybill_count_status],
    [2, 3, 'MISMATCH']
  );
  assert.equal(totals.control_status, 'MATCHED');
  const exact = await batchWithLines('GHN-W4', 100_000, [[1, 100_000, 0]], 1);
  assert.equal((await get(owner, url(period, exact))).body.totals.waybill_count_status, 'MATCHED');
});
