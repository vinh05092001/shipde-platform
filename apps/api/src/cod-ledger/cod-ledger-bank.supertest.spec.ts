import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { Test } from '@nestjs/testing';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { RoleEnum } from '@prisma/client';
import type {
  BankAllocationList,
  CodLedgerBankLeg,
  CodLedgerListResponse,
} from '@shipde/contracts';
import request from 'supertest';
import { resolveAccessTokenSecret, signAccessToken } from '../auth/token.util';
import type { PrismaService } from '../prisma/prisma.service';

// FEAT-COD-01 A2: bank leg, period filter and per-state summary over HTTP + PostgreSQL.
const shop = randomUUID();
const other = randomUUID();
const previousUrl = process.env.DATABASE_URL;
const DAY = 24 * 60 * 60 * 1000;
/** Vietnam calendar date (UTC+7) of an instant, as the period filter reads it. */
const vnDate = (ms: number) => new Date(ms + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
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
      full_name: 'COD bank leg fixture',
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

const ledger = (token: string, query = '') =>
  request(app.getHttpServer())
    .get(`/api/v1/cod-ledger${query}`)
    .set('x-correlation-id', randomUUID())
    .set('Authorization', `Bearer ${token}`);
function legs(res: request.Response): Map<string, CodLedgerBankLeg> {
  assert.equal(res.status, 200);
  const body = res.body as CodLedgerListResponse;
  // D20: one bank leg per line, in the same order.
  assert.deepEqual(
    body.bank_legs.map((l) => l.shipment_id),
    body.data.map((l) => l.shipment_id)
  );
  return new Map(body.bank_legs.map((l) => [l.shipment_id, l]));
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
    throw new Error('[FAIL_CLOSED] COD ledger bank Supertests require a PostgreSQL DATABASE_URL.');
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
    data: [shop, other].map((id) => ({ id, code: id, name: 'COD bank leg shop' })),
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
  await shipment('fees', a, 10_000n);
  await shipment('twice', a, 30_000n);
  await shipment('none', a, 40_000n);
  await shipment('replaced', a, 60_000n);
  await shipment('reversed', a, 70_000n);
  await shipment('other-account', b, 80_000n);
  await shipment('old', a, 90_000n, new Date(Date.now() - 200 * DAY));
  const w = (key: string) => ids[`${key}:waybill`];
  bankLine = await bankLineOf(shop);
  const old = await batchImport(shop, a, 1, [[w('replaced'), 'B-REPL', 60_000n, 0n]]);
  const latest = await batchImport(shop, a, 2, [
    [w('full'), 'B-FULL', 100_000n, 10_000n],
    [w('partial'), 'B-PART', 200_000n, 10_000n],
    [w('awaiting'), 'B-WAIT', 50_000n, 5_000n],
    [w('fees'), 'B-FEES', 10_000n, 20_000n],
    [w('twice'), 'B-ONE', 30_000n, 0n],
    [w('twice'), 'B-TWO', 30_000n, 0n],
    // Revision 2 replaces B-REPL without the 'replaced' waybill.
    ['FILLER-WAYBILL', 'B-REPL', 60_000n, 0n],
    [w('reversed'), 'B-REV', 70_000n, 0n],
  ]);
  const onB = await batchImport(shop, b, 1, [[w('other-account'), 'B-OTHER', 80_000n, 0n]]);
  await allocate(shop, a, 'B-FULL', latest, 90_000n);
  await allocate(shop, a, 'B-PART', latest, 50_000n);
  await allocate(shop, a, 'B-REPL', old, 60_000n);
  await allocate(shop, b, 'B-OTHER', onB, 80_000n);
  // FEAT-BNK-03 D13: a reversed link is deleted and kept only as a reversal row.
  await db.bankAllocationReversal.create({
    data: {
      allocation_id: randomUUID(),
      merchant_id: shop,
      bank_line_id: bankLine,
      carrier_account_id: a,
      batch_ref: 'B-REV',
      carrier_statement_import_id: latest,
      amount_vnd: 70_000n,
      allocated_by: randomUUID(),
      allocated_at: new Date(),
      reversed_by: randomUUID(),
      reason_code: 'WRONG_BATCH',
      note: 'fixture',
    },
  });
  // Another shop's batch with the same reference and its own allocation never counts here.
  const foreign = await batchImport(other, c, 1, [[w('awaiting'), 'B-WAIT', 50_000n, 0n]]);
  await allocate(other, c, 'B-WAIT', foreign, 50_000n, await bankLineOf(other));
  await db.carrierStatement.create({
    data: {
      merchant_id: shop,
      carrier_account_id: a,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      checksum: randomUUID().replace(/-/g, ''),
      file_storage_key: `fixture/${randomUUID()}`,
      rows: {
        create: [
          {
            line_number: 1,
            tracking_code: 'FIXTURE',
            fee_type: 'COD',
            cod_collected: 100_000n,
            raw_data: {},
            match_status: 'MATCHED_EXACT',
            matched_shipment_id: ids.full,
          },
        ],
      },
    },
  });
  owner = await session('OWNER');
  restricted = await session('ACCOUNTANT', [a]);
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

test('AC-COD-01-10 each line carries its bank leg from confirmed allocations', async () => {
  const byId = legs(await ledger(owner));
  const leg = (key: string) => byId.get(ids[key]);
  assert.deepEqual(leg('full'), {
    shipment_id: ids.full,
    bank_status: 'RECEIVED',
    bank_received_cod_vnd: 100_000,
    bank_batch: {
      batch_ref: 'B-FULL',
      carrier_statement_import_id: leg('full')?.bank_batch?.carrier_statement_import_id,
      net_vnd: 90_000,
      allocated_vnd: 90_000,
    },
  });
  assert.equal(leg('partial')?.bank_status, 'PARTIALLY_RECEIVED');
  assert.equal(leg('partial')?.bank_received_cod_vnd, null);
  assert.deepEqual(
    [leg('partial')?.bank_batch?.net_vnd, leg('partial')?.bank_batch?.allocated_vnd],
    [190_000, 50_000]
  );
  assert.equal(leg('awaiting')?.bank_status, 'AWAITING_BANK');
  assert.equal(leg('awaiting')?.bank_batch?.allocated_vnd, 0);
  assert.equal(leg('fees')?.bank_status, 'NO_TRANSFER_DUE');
  assert.equal(leg('twice')?.bank_status, 'MULTIPLE_BATCHES');
  assert.equal(leg('twice')?.bank_batch, null);
  assert.equal(leg('none')?.bank_status, 'NOT_IN_BATCH');
  // The replaced revision and its allocation never place the shipment in the batch.
  assert.equal(leg('replaced')?.bank_status, 'NOT_IN_BATCH');
  assert.equal(leg('reversed')?.bank_status, 'AWAITING_BANK');
  assert.equal(leg('other-account')?.bank_status, 'RECEIVED');
});

test('AC-COD-01-11 an account outside the grants is RESTRICTED; another shop never counts', async () => {
  const byId = legs(await ledger(restricted));
  assert.deepEqual(byId.get(ids['other-account']), {
    shipment_id: ids['other-account'],
    bank_status: 'RESTRICTED',
    bank_received_cod_vnd: null,
    bank_batch: null,
  });
  assert.equal(byId.get(ids.full)?.bank_status, 'RECEIVED');
  // The other shop's B-WAIT line names this waybill and is not this shop's batch.
  assert.equal(byId.get(ids.awaiting)?.bank_batch?.net_vnd, 45_000);
  assert.equal(byId.get(ids.awaiting)?.bank_status, 'AWAITING_BANK');
});

test('AC-COD-01-12 the period keeps lines delivered inside it; errors name the field', async () => {
  const all = await ledger(owner);
  assert.equal(all.body.summary, null);
  assert.equal(all.body.data.length, 10);
  const from = vnDate(Date.now() - 10 * DAY);
  const to = vnDate(Date.now());
  const window = await ledger(owner, `?from=${from}&to=${to}`);
  assert.equal(window.status, 200);
  assert.equal(window.headers['cache-control'], 'private, no-store');
  assert.equal(
    window.body.data.some((l: { shipment_id: string }) => l.shipment_id === ids.old),
    false
  );
  assert.equal(window.body.data.length, 9);
  for (const [query, field] of [
    ['?from=2026-02-30', 'from'],
    [`?from=${to}&to=${from}`, 'from'],
    [`?from=${vnDate(Date.now() - 120 * DAY)}&to=${to}`, 'to'],
  ]) {
    const res = await ledger(owner, query);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, 'VALIDATION_ERROR');
    assert.equal(res.body.error.fields[0].field, field);
    assert.doesNotMatch(JSON.stringify(res.body), /2026-02-30/);
  }
});

test('AC-COD-01-13 the summary covers every line of the period, not just the page', async () => {
  const from = vnDate(Date.now() - 10 * DAY);
  const res = await ledger(owner, `?from=${from}&page_size=2`);
  assert.equal(res.status, 200);
  assert.equal(res.body.data.length, 2);
  const summary = (res.body as CodLedgerListResponse).summary;
  assert.ok(summary);
  assert.equal(summary.from, from);
  const row = (state: string) => summary.states.find((s) => s.state === state)?.totals;
  assert.deepEqual(row('MATCHED'), {
    shipment_count: 1,
    expected_cod_vnd: 100_000,
    carrier_reported_cod_vnd: 100_000,
    bank_received_count: 1,
    bank_received_cod_vnd: 100_000,
  });
  assert.equal(row('AWAITING_CARRIER_REPORT')?.shipment_count, 8);
  assert.equal(row('AWAITING_CARRIER_REPORT')?.carrier_reported_cod_vnd, null);
  assert.deepEqual(summary.total, {
    shipment_count: 9,
    expected_cod_vnd: 640_000,
    carrier_reported_cod_vnd: 100_000,
    bank_received_count: 2,
    bank_received_cod_vnd: 180_000,
  });
});

test('FEAT-BAT-03 close pins bank reads even when a later staged version replaces the waybill', async () => {
  const carrierAccount = accounts.a;
  const original = await db.bankAllocation.findFirstOrThrow({
    where: { merchant_id: shop, carrier_account_id: carrierAccount, batch_ref: 'B-FULL' },
  });
  const period = await db.auditPeriod.create({
    data: {
      merchant_id: shop,
      carrier_account_id: carrierAccount,
      period_start: new Date('2026-11-01'),
      period_end: new Date('2026-11-30'),
      created_by: randomUUID(),
    },
  });
  // Manually attached references also need pins, not just batches with source_import_id.
  await db.settlementBatch.createMany({
    data: ['B-FULL', 'B-LATE'].map((external_batch_ref) => ({
      merchant_id: shop,
      period_id: period.id,
      carrier_account_id: carrierAccount,
      external_batch_ref,
      carrier_reported_amount_vnd: 90_000n,
      created_by: randomUUID(),
    })),
  });
  const transition = (action: 'close' | 'reopen', key = randomUUID()) =>
    request(app.getHttpServer())
      .post(`/api/v1/audit-periods/${period.id}/${action}`)
      .set('Authorization', `Bearer ${owner}`)
      .set('Idempotency-Key', key)
      .send(action === 'close' ? {} : { reason_code: 'LATE_CARRIER_DATA', note: 'Bảng kê mới' });
  const list = async (batchRef = 'B-FULL') => {
    const res = await request(app.getHttpServer())
      .get('/api/v1/bank-allocations')
      .set('Authorization', `Bearer ${owner}`)
      .query({ carrier_account_id: carrierAccount, batch_ref: batchRef });
    assert.equal(res.status, 200);
    return res.body.data as BankAllocationList;
  };

  const key = randomUUID();
  assert.equal((await transition('close', key)).status, 200);
  const replacement = await batchImport(shop, carrierAccount, 3, [
    [ids['none:waybill'], 'B-FULL', 45_000n, 5_000n],
    [ids['replaced:waybill'], 'B-LATE', 30_000n, 0n],
  ]);
  assert.equal((await transition('close', key)).status, 200, 'a replay must not repin');

  const frozen = legs(await ledger(owner));
  assert.equal(frozen.get(ids.full)?.bank_received_cod_vnd, 100_000);
  assert.deepEqual(frozen.get(ids.full)?.bank_batch, {
    batch_ref: 'B-FULL',
    carrier_statement_import_id: original.carrier_statement_import_id,
    net_vnd: 90_000,
    allocated_vnd: 90_000,
    pending_statement_import_id: replacement,
  });
  assert.equal(frozen.get(ids.none)?.bank_status, 'NOT_IN_BATCH');
  assert.equal(frozen.get(ids.replaced)?.bank_status, 'NOT_IN_BATCH');
  const closedList = await list();
  assert.equal(closedList.batch?.carrier_statement_import_id, original.carrier_statement_import_id);
  assert.equal(closedList.batch?.remaining_vnd, 0);
  assert.equal(closedList.batch?.over_allocated, false);
  assert.equal(closedList.pending_statement_import_id, replacement);
  assert.deepEqual(await list('B-LATE'), {
    batch: null,
    line: null,
    items: [],
    has_more: false,
    pending_statement_import_id: replacement,
  });

  assert.equal((await transition('reopen')).status, 200);
  const reopened = legs(await ledger(owner));
  assert.equal(reopened.get(ids.full)?.bank_status, 'NOT_IN_BATCH');
  assert.equal(reopened.get(ids.none)?.bank_batch?.carrier_statement_import_id, replacement);
  assert.equal(reopened.get(ids.none)?.bank_batch?.pending_statement_import_id, undefined);
  assert.equal(reopened.get(ids.replaced)?.bank_batch?.net_vnd, 30_000);
  assert.equal((await list()).batch?.remaining_vnd, -50_000);
  assert.equal((await list()).pending_statement_import_id, undefined);
  assert.equal((await transition('close')).status, 200);
  assert.equal((await list()).batch?.carrier_statement_import_id, replacement);
});
