import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, test } from 'node:test';
import { PrismaClient } from '@prisma/client';
import type { ShipmentScopeRefs } from '../cod-ledger/cod-scope';
import { readMissingPage } from './missing-statement-list.repository';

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
    if (db && shops.length) {
      // Line matches reference shipments with ON DELETE NO ACTION: remove them before the merchant.
      await db.carrierStatementLineMatch.deleteMany({ where: { merchant_id: { in: shops } } });
      // Cascades to this run's accounts, orders, shipments, statements and matches only.
      await db.merchant.deleteMany({ where: { id: { in: shops } } });
    }
  } finally {
    await db?.$disconnect();
  }
});

async function shop() {
  const id = randomUUID();
  shops.push(id);
  await db.merchant.create({ data: { id, code: id, name: 'MIS-01 A2 list' } });
  const account = async () =>
    (
      await db.carrierAccount.create({
        data: {
          merchant_id: id,
          carrier_code: 'GHN',
          label: randomUUID(),
          encrypted_credentials: 'unused',
        },
      })
    ).id;
  return { id, accounts: [await account(), await account()] };
}

type Ship = {
  account: string;
  status?: 'DELIVERED' | 'IN_TRANSIT';
  delivered_at?: Date | null;
  branch_id?: string | null;
  warehouse_id?: string | null;
};

async function shipment(merchant: string, s: Ship) {
  const code = `MIS01A2-${randomUUID()}`;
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
      carrier_account_id: s.account,
      tracking_code: code.toUpperCase(),
      current_status: s.status ?? 'DELIVERED',
      delivered_at:
        s.delivered_at === undefined ? new Date('2026-11-01T03:00:00Z') : s.delivered_at,
      branch_id: s.branch_id ?? null,
      warehouse_id: s.warehouse_id ?? null,
    },
  });
  return row.id;
}

/** One staged statement line of `account`, optionally with a match result and a manual link. */
async function line(merchant: string, account: string, revision: number) {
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
  const row = await db.carrierStatementImportLine.create({
    data: {
      import_id: imp.id,
      merchant_id: merchant,
      row_number: 2,
      status: 'VALID',
      raw_payload: {},
      raw_sha256: '0'.repeat(64),
      waybill: 'W',
      // A non-ERROR line must carry every key and amount (carrier_statement_import_lines_complete_check).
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
  return { importId: imp.id, lineId: row.id };
}

const matched = (merchant: string, importId: string, shipmentId: string) =>
  db.waybillMatchResult.create({
    data: {
      merchant_id: merchant,
      import_id: importId,
      row_number: 2,
      waybill: 'W',
      normalization_version: 1,
      rule: 'PRIMARY_EXACT',
      status: 'MATCHED',
      shipment_id: shipmentId,
      created_by: randomUUID(),
    },
  });

const link = (merchant: string, lineId: string, shipmentId: string, linked: boolean) => {
  // One client timestamp for both ends: the DB default for linked_at can be later than a
  // client-side unlinked_at and trip the unlinked_at >= linked_at check.
  const at = new Date();
  return db.carrierStatementLineMatch.create({
    data: {
      merchant_id: merchant,
      line_id: lineId,
      shipment_id: shipmentId,
      status: linked ? 'LINKED' : 'UNLINKED',
      link_reason: 'fixture',
      linked_by: randomUUID(),
      linked_at: at,
      ...(linked ? {} : { unlink_reason: 'fixture', unlinked_by: randomUUID(), unlinked_at: at }),
    },
  });
};

const ALL: ShipmentScopeRefs = { tenantWide: true };

test('AC-MIS-01-07 PostgreSQL: delivered, unmatched, unlinked waybills of the shop and granted accounts, oldest first', async () => {
  const mine = await shop();
  const other = await shop();
  const [acc, acc2] = mine.accounts;
  const undated = await shipment(mine.id, { account: acc, delivered_at: null });
  const older = await shipment(mine.id, { account: acc, delivered_at: new Date('2026-10-01Z') });
  const open = await shipment(mine.id, { account: acc });
  const unlinked = await shipment(mine.id, { account: acc });
  const hasMatch = await shipment(mine.id, { account: acc });
  const hasLink = await shipment(mine.id, { account: acc });
  await shipment(mine.id, { account: acc, status: 'IN_TRANSIT' });
  await shipment(mine.id, { account: acc2 }); // not in the account list
  await shipment(other.id, { account: other.accounts[0] }); // another shop

  const a = await line(mine.id, acc, 1);
  await matched(mine.id, a.importId, hasMatch);
  const b = await line(mine.id, acc, 2);
  await link(mine.id, b.lineId, hasLink, true);
  const c = await line(mine.id, acc, 3);
  await link(mine.id, c.lineId, unlinked, false);

  const page = (q: { page: number; pageSize: number; accountIds?: string[] }) =>
    readMissingPage(db, { merchantId: mine.id, accountIds: [acc], scope: ALL, ...q });
  const rows = await page({ page: 1, pageSize: 50 });
  assert.equal(rows[0].id, undated, 'undated waybills come first');
  assert.equal(rows[1].id, older);
  assert.deepEqual(
    rows
      .slice(2)
      .map((r) => r.id)
      .sort(),
    [open, unlinked].sort()
  );
  assert.equal(rows[0].delivered_at, null);
  assert.ok(rows[1].delivered_at instanceof Date);
  assert.deepEqual(Object.keys(rows[1]).sort(), [
    'carrier_account_id',
    'delivered_at',
    'id',
    'tracking_code',
  ]);

  // page_size + 1 rows are read; the second page starts after the first.
  assert.equal((await page({ page: 1, pageSize: 2 })).length, 3);
  assert.deepEqual(
    (await page({ page: 2, pageSize: 2 })).map((r) => r.id),
    rows.slice(2).map((r) => r.id)
  );
  // Another shop's account id never reads that shop's waybills.
  assert.deepEqual(await page({ page: 1, pageSize: 50, accountIds: other.accounts }), []);
});

test('AC-MIS-01-07 PostgreSQL: branch and warehouse scope as the order read rule', async () => {
  const mine = await shop();
  const [acc] = mine.accounts;
  const inWh = await shipment(mine.id, { account: acc, warehouse_id: 'WH1' });
  const inWhBranch = await shipment(mine.id, {
    account: acc,
    warehouse_id: 'WH1',
    branch_id: 'B9',
  });
  await shipment(mine.id, { account: acc, warehouse_id: 'WH2' });
  await shipment(mine.id, { account: acc }); // neither dimension: tenant-wide readers only

  const read = (scope: ShipmentScopeRefs) =>
    readMissingPage(db, { merchantId: mine.id, accountIds: [acc], scope, page: 1, pageSize: 50 });
  assert.equal((await read(ALL)).length, 4);
  const ids = async (scope: ShipmentScopeRefs) => (await read(scope)).map((r) => r.id).sort();
  assert.deepEqual(
    await ids({ tenantWide: false, branches: null, warehouses: ['WH1'] }),
    [inWh, inWhBranch].sort()
  );
  assert.deepEqual(await ids({ tenantWide: false, branches: [], warehouses: ['WH1'] }), [inWh]);
  assert.deepEqual(await ids({ tenantWide: false, branches: [], warehouses: [] }), []);
});
