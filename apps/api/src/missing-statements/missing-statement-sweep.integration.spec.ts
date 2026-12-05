import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import { missingStatementHistory } from './missing-statement-history';
import { sweepMissingStatements } from './missing-statement-sweep';

const shops: string[] = [];
let db: PrismaClient;

before(() => {
  // CI copies .env.example without exporting DATABASE_URL; that database is the runner's own.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  const parsed = url && URL.canParse(url) ? new URL(url) : null;
  if (
    !parsed ||
    !/^postgres(ql)?:$/.test(parsed.protocol) ||
    !parsed.hostname ||
    parsed.pathname.length < 2
  )
    throw new Error('[FAIL_CLOSED] Inject DATABASE_URL for a dedicated PostgreSQL test database.');
  db = new PrismaClient({ datasources: { db: { url } } });
});
after(async () => {
  try {
    // Cascades to this run's accounts, orders, shipments, statements, matches and history only.
    if (db && shops.length) await db.merchant.deleteMany({ where: { id: { in: shops } } });
  } finally {
    await db?.$disconnect();
  }
});

async function shop() {
  const id = randomUUID();
  shops.push(id);
  await db.merchant.create({ data: { id, code: id, name: 'MIS-02 A2 sweep' } });
  const account = await db.carrierAccount.create({
    data: { merchant_id: id, carrier_code: 'GHN', label: randomUUID(), encrypted_credentials: 'x' },
  });
  return { id, account: account.id };
}

async function shipment(merchant: string, account: string) {
  const code = `MIS02A2-${randomUUID()}`;
  const order = await db.order.create({
    data: {
      merchant_id: merchant,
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
      merchant_id: merchant,
      order_id: order.id,
      order_code: code,
      carrier_code: 'GHN',
      carrier_account_id: account,
      tracking_code: code.toUpperCase(),
      current_status: 'DELIVERED',
      delivered_at: new Date('2026-11-01T03:00:00Z'),
    },
  });
  return row.id;
}

/** A staged statement line of `account` with a MATCHED result for `shipmentId`. */
async function matched(merchant: string, account: string, revision: number, shipmentId: string) {
  const imp = await db.carrierStatementImport.create({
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
      line_count: 1,
      error_line_count: 0,
      warning_line_count: 0,
      batches: [],
      created_by: randomUUID(),
    },
  });
  await db.carrierStatementImportLine.create({
    data: {
      import_id: imp.id,
      merchant_id: merchant,
      row_number: 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      waybill: 'W',
      batch_ref: 'B1',
      reported_on: new Date('2026-11-30'),
      cod_vnd: 0n,
      fee_base_vnd: 1000n,
      fee_surcharge_vnd: 0n,
      fee_cod_vnd: 0n,
      fee_insurance_vnd: 0n,
      fee_return_vnd: 0n,
      fee_vat_vnd: 0n,
      fee_total_vnd: 1000n,
    },
  });
  await db.waybillMatchResult.create({
    data: {
      merchant_id: merchant,
      import_id: imp.id,
      row_number: 2,
      waybill: 'W',
      normalization_version: 1,
      rule: 'PRIMARY_EXACT',
      status: 'MATCHED',
      shipment_id: shipmentId,
      created_by: randomUUID(),
    },
  });
}

test('AC-MIS-02-10 PostgreSQL: a scoped pass records unmatched waybills and a line arrival once', async () => {
  const mine = await shop();
  const other = await shop();
  const open = await shipment(mine.id, mine.account);
  const tracked = await shipment(mine.id, mine.account);
  const alreadyMatched = await shipment(mine.id, mine.account);
  const foreign = await shipment(other.id, other.account);
  await matched(mine.id, mine.account, 1, alreadyMatched);

  const scope = { merchant_id: mine.id };
  const first = await sweepMissingStatements(db, { now: new Date('2026-12-01Z'), scope });
  assert.deepEqual([first.appended, first.failed, first.next], [2, 0, null]);
  await matched(mine.id, mine.account, 2, tracked);
  const second = await sweepMissingStatements(db, { now: new Date('2026-12-02Z'), scope });
  assert.deepEqual([second.appended, second.unchanged], [1, 1]);
  const third = await sweepMissingStatements(db, { now: new Date('2026-12-03Z'), scope });
  assert.deepEqual([third.appended, third.unchanged], [0, 1], 'received waybill is not re-read');

  const outcomes = async (merchant: string, id: string) =>
    (await missingStatementHistory(db, merchant, id)).map((e) => [e.outcome, e.reason_code]);
  assert.deepEqual(await outcomes(mine.id, open), [['DATA_INCOMPLETE', 'NO_SETTLEMENT_POLICY']]);
  assert.deepEqual(await outcomes(mine.id, tracked), [
    ['DATA_INCOMPLETE', 'NO_SETTLEMENT_POLICY'],
    ['STATEMENT_RECEIVED', null],
  ]);
  assert.deepEqual(await outcomes(mine.id, alreadyMatched), []);
  assert.deepEqual(await outcomes(other.id, foreign), [], 'another shop is outside the scope');
});
