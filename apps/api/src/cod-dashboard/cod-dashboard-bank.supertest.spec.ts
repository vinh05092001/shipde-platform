import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type { CodDashboard } from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-DASH-04 A2: the dashboard's bank leg (D9-D12) over HTTP + PostgreSQL.
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
const recent = new Date(Date.now() - 2 * DAY);
let app: NestExpressApplication;
let db: PrismaService;
let owner: string;
let restricted: string;
let warehouse: string;
let bankLine: string;
const ids: Record<string, string> = {};
const accounts: Record<string, string> = {};

async function session(role: RoleEnum, carrier_account_scopes: string[] = []) {
  const user = await db.user.create({
    data: {
      merchant_id: shop,
      full_name: 'COD dashboard bank fixture',
      password_hash: 'fixture',
      role,
      status: 'active',
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes,
    },
  });
  const sid = randomUUID();
  const { token } = signAccessToken(
    { sub: user.id, sid, mid: shop, role, st: 'ACTIVE' },
    resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET),
    3600
  );
  const { SessionService } = await import('../session/session.service.js');
  await app
    .get(SessionService)
    .create({ sessionId: sid, userId: user.id, merchantId: shop, token });
  return token;
}

async function shipment(key: string, account: string, cod: bigint, delivered_at = recent) {
  const code = `${key}-${randomUUID()}`.toUpperCase();
  const order = await db.order.create({
    data: {
      merchant_id: shop,
      order_code: code,
      recipient_name: 'Fixture',
      recipient_phone: '0000000000',
      recipient_province: 'Test',
      recipient_address: 'Test',
      created_at: new Date(),
    },
  });
  const row = await db.shipment.create({
    data: {
      merchant_id: shop,
      order_id: order.id,
      order_code: code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: code,
      current_status: 'DELIVERED',
      cod_amount: cod,
      warehouse_id: warehouse,
      delivered_at,
    },
  });
  ids[key] = row.id;
  ids[`${key}:waybill`] = code;
}

/** A STAGED carrier statement revision; each line is [waybill, batch_ref, cod, fee]. */
async function batchImport(
  merchant: string,
  account: string,
  revision: number,
  lines: [string, string, bigint, bigint][]
) {
  const row = await db.carrierStatementImport.create({
    data: {
      merchant_id: merchant,
      carrier_account_id: account,
      revision,
      status: 'STAGED',
      file_name: 'fixture.csv',
      file_size_bytes: 1,
      file_sha256: randomUUID().replaceAll('-', '').padEnd(64, '0'),
      storage_path: `fixture/${randomUUID()}.csv`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: lines.length,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: randomUUID(),
    },
  });
  await db.carrierStatementImportLine.createMany({
    data: lines.map(([waybill, batch_ref, cod_vnd, fee_total_vnd], i) => ({
      import_id: row.id,
      merchant_id: merchant,
      row_number: i + 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      waybill,
      batch_ref,
      reported_on: recent,
      cod_vnd,
      // complete_check: a non-ERROR line carries every fee component, summing to the total.
      fee_base_vnd: fee_total_vnd,
      fee_surcharge_vnd: 0n,
      fee_cod_vnd: 0n,
      fee_insurance_vnd: 0n,
      fee_return_vnd: 0n,
      fee_vat_vnd: 0n,
      fee_total_vnd,
    })),
  });
  return row.id;
}

/** A CREDIT line of a STAGED bank statement import of the shop (FEAT-IMP-05). */
async function bankLineOf(merchant: string) {
  const bankImport = await db.bankStatementImport.create({
    data: {
      merchant_id: merchant,
      revision: 1,
      status: 'STAGED',
      file_name: 'bank.csv',
      file_size_bytes: 1,
      file_sha256: randomUUID().replaceAll('-', '').padEnd(64, '0'),
      storage_path: `fixture/${randomUUID()}.csv`,
      mapping_version: 1,
      normalization_version: 1,
      line_count: 1,
      error_line_count: 0,
      warning_line_count: 0,
      duplicate_line_count: 0,
      candidate_line_count: 1,
      created_by: randomUUID(),
    },
  });
  const line = await db.bankStatementImportLine.create({
    data: {
      import_id: bankImport.id,
      merchant_id: merchant,
      row_number: 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      // complete_check: a non-ERROR line carries the whole canonical transaction.
      transaction_id: `TX-${randomUUID()}`,
      posted_at: recent,
      canonical_sha256: '0'.repeat(64),
      amount_vnd: 10_000_000n,
      direction: 'CREDIT',
      is_duplicate: false,
    },
  });
  return line.id;
}

async function allocate(
  merchant: string,
  account: string,
  batch_ref: string,
  importId: string,
  amount: bigint,
  line = bankLine
) {
  await db.bankAllocation.create({
    data: {
      merchant_id: merchant,
      bank_line_id: line,
      carrier_account_id: account,
      batch_ref,
      carrier_statement_import_id: importId,
      amount_vnd: amount,
      allocated_by: randomUUID(),
    },
  });
}

before(async () => {
  const url =
    previousUrl
      ?.trim()
      .replace(/^["']|["']$/g, '')
      .trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (!parsed || !/^postgres(?:ql)?:$/.test(parsed.protocol) || parsed.pathname.length < 2)
    throw new Error(
      '[FAIL_CLOSED] COD dashboard bank Supertests require a PostgreSQL DATABASE_URL.'
    );
  process.env.DATABASE_URL = url;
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD dashboard bank shop' })),
  });
  for (const [key, merchant] of [
    ['a', shop],
    ['b', shop],
    ['c', other],
  ]) {
    const row = await db.carrierAccount.create({
      data: {
        merchant_id: merchant,
        carrier_code: 'GHN',
        label: randomUUID(),
        encrypted_credentials: 'unused',
      },
    });
    accounts[key] = row.id;
  }
  const wh = await db.warehouse.create({
    data: {
      merchant_id: shop,
      code: `WH-${randomUUID()}`,
      name: 'Kho COD',
      contact_name: 'Test',
      contact_phone: '0',
      address_line: 'Test',
      district: 'Test',
      city: 'Test',
      address_json: {},
    },
  });
  warehouse = wh.code;
  const { a, b, c } = accounts;
  await shipment('full', a, 100_000n);
  await shipment('partial', a, 200_000n);
  await shipment('awaiting', a, 50_000n);
  await shipment('none', a, 40_000n);
  await shipment('other-account', b, 80_000n);
  const w = (key: string) => ids[`${key}:waybill`];
  bankLine = await bankLineOf(shop);
  const onA = await batchImport(shop, a, 1, [
    [w('full'), 'B-FULL', 100_000n, 10_000n],
    [w('partial'), 'B-PART', 200_000n, 10_000n],
    [w('awaiting'), 'B-WAIT', 50_000n, 5_000n],
  ]);
  const onB = await batchImport(shop, b, 1, [[w('other-account'), 'B-OTHER', 80_000n, 0n]]);
  await allocate(shop, a, 'B-FULL', onA, 90_000n);
  await allocate(shop, a, 'B-PART', onA, 50_000n);
  await allocate(shop, b, 'B-OTHER', onB, 80_000n);
  // Another shop's batch with the same reference and its own allocation never counts here.
  const foreign = await batchImport(other, c, 1, [[w('awaiting'), 'B-WAIT', 50_000n, 0n]]);
  await allocate(other, c, 'B-WAIT', foreign, 50_000n, await bankLineOf(other));
  ids.st1 = await statement(a, '2026-11-30', [
    ['full', 100_000n],
    ['partial', 200_000n],
  ]);
  ids.st2 = await statement(b, '2026-11-29', [['other-account', 80_000n]]);
  owner = await session('OWNER');
  restricted = await session('ACCOUNTANT', [a]);
});

/** A carrier statement of the shop whose rows exactly match the given shipments. */
async function statement(account: string, end: string, rows: [string, bigint][]) {
  const st = await db.carrierStatement.create({
    data: {
      merchant_id: shop,
      carrier_account_id: account,
      period_start: new Date('2026-11-01'),
      period_end: new Date(end),
      checksum: randomUUID().replace(/-/g, ''),
      file_storage_key: `fixture/${randomUUID()}`,
      rows: {
        create: rows.map(([key, cod], i) => ({
          line_number: i + 1,
          tracking_code: ids[`${key}:waybill`],
          fee_type: 'COD',
          cod_collected: cod,
          raw_data: {},
          match_status: 'MATCHED_EXACT',
          matched_shipment_id: ids[key],
        })),
      },
    },
  });
  return st.id;
}

after(async () => {
  try {
    if (db) await db.merchant.deleteMany({ where: { id: { in: [shop, other] } } });
  } finally {
    await app?.close();
    if (previousUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousUrl;
  }
});

async function dashboard(token: string): Promise<CodDashboard> {
  const res = await request(app.getHttpServer())
    .get('/api/v1/cod-ledger/dashboard')
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  return res.body.data as CodDashboard;
}
const batch = (data: CodDashboard, id: string) => {
  const b = data.batches.find((x) => x.statement_id === id);
  return [b?.bank_status, b?.bank_received_count, b?.bank_received_vnd];
};
const count = (data: CodDashboard, status: string) =>
  data.bank.statuses.find((s) => s.bank_status === status)?.shipment_count;

test('AC-DASH-04-07 the bank block sums only fully evidenced shipments, once each', async () => {
  const data = await dashboard(owner);
  assert.equal(data.totals.shipment_count, 5);
  assert.equal(data.bank.status, 'PARTLY_EVIDENCED');
  // full (its line COD, 100 000) and other-account (80 000); the partly paid batch adds nothing.
  assert.equal(data.bank.received_cod_vnd, 180_000);
  assert.equal(data.bank.received_count, 2);
  assert.deepEqual(
    data.bank.statuses.map((s) => [s.bank_status, s.shipment_count, s.expected_cod_vnd]),
    [
      ['NOT_IN_BATCH', 1, 40_000],
      ['MULTIPLE_BATCHES', 0, 0],
      ['RESTRICTED', 0, 0],
      ['NO_TRANSFER_DUE', 0, 0],
      ['AWAITING_BANK', 1, 50_000],
      ['PARTIALLY_RECEIVED', 1, 200_000],
      ['RECEIVED', 2, 180_000],
    ]
  );
});

test('AC-DASH-04-08 each batch states the bank evidence of its own shipments', async () => {
  const data = await dashboard(owner);
  assert.deepEqual(batch(data, ids.st1), ['PARTLY_EVIDENCED', 1, 100_000]);
  assert.deepEqual(batch(data, ids.st2), ['EVIDENCED', 1, 80_000]);
});

test('AC-DASH-04-09 an ungranted account is RESTRICTED; another shop never counts', async () => {
  const data = await dashboard(restricted);
  assert.equal(count(data, 'RESTRICTED'), 1);
  assert.equal(data.bank.received_cod_vnd, 100_000);
  assert.deepEqual(batch(data, ids.st2), ['NO_EVIDENCE', 0, null]);
  // The other shop's fully allocated B-WAIT names this waybill and is not this shop's batch.
  assert.equal(count(data, 'AWAITING_BANK'), 1);
});
