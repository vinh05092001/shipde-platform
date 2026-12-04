import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { BILLING_PERMISSION } from './billing.service';
import { ledgerLine, type LedgerRow } from './usage-ledger';
import { amountTotals, linePrice, vnd } from './usage-price';
import { UsageStatementService } from './usage-statement.service';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const EVENT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const NOV = { id: 'v-nov', code: 'LIST-2026-11', price: 1000, from: '2026-11-01T00:00:00.000Z' };
const DEC = { id: 'v-dec', code: 'LIST-2026-12', price: 1500, from: '2026-11-30T17:00:00.000Z' };

const priced = (v: typeof NOV | null) => ({
  price_version_id: v?.id ?? null,
  price_code: v?.code ?? null,
  unit_price_vnd: v?.price ?? null,
  price_effective_from: v ? new Date(v.from) : null,
});

const row = (over: Partial<LedgerRow>): LedgerRow => ({
  kind: 'CHARGE',
  id: EVENT,
  occurred_at: new Date(DEC.from),
  billable_event_id: EVENT,
  waybill: 'W1',
  carrier_account_id: 'acc',
  shipment_id: 'ship',
  statement_id: 'st',
  statement_row_id: 'row',
  billed_at: new Date(DEC.from),
  reason_code: null,
  ...priced(DEC),
  ...over,
});

test('AC-BIL-02-10 a line carries its charge version and units x price in integer VND', () => {
  const charge = ledgerLine(row({}), new Map());
  assert.deepEqual(charge.price_version, {
    id: DEC.id,
    code: DEC.code,
    unit_price_vnd: 1500,
    effective_from: DEC.from,
  });
  assert.equal(charge.amount_vnd, 1500);
  // A December waiver of a November charge returns the November price, not today's.
  const waiver = ledgerLine(
    row({
      kind: 'WAIVER',
      id: 'adj',
      reason_code: 'AUDIT_REVERSED',
      billed_at: new Date('2026-11-30T16:59:59.999Z'),
      ...priced(NOV),
    }),
    new Map()
  );
  assert.deepEqual([waiver.price_version?.code, waiver.amount_vnd], [NOV.code, -1000]);
  const back = ledgerLine(row({ kind: 'REINSTATEMENT', reason_code: 'CORRECTION' }), new Map());
  assert.equal(back.amount_vnd, 1500);
  // The period total is the database's signed bigint sum; it may be negative.
  assert.deepEqual(amountTotals({ amount_vnd: 2000n, unpriced_lines: 0 }), {
    amount_vnd: 2000,
    unpriced_lines: 0,
  });
  assert.equal(amountTotals({ amount_vnd: -1000n, unpriced_lines: 0 }).amount_vnd, -1000);
});

test('AC-BIL-02-11 an unpriced line and a period with one are explicit nulls, never a default', () => {
  const line = ledgerLine(row(priced(null)), new Map());
  assert.deepEqual([line.price_version, line.amount_vnd], [null, null]);
  // A partial sum is never presented as the bill.
  assert.deepEqual(amountTotals({ amount_vnd: 1500n, unpriced_lines: 2 }), {
    amount_vnd: null,
    unpriced_lines: 2,
  });
});

test('AC-BIL-02-11 the price lookup and the period sum are bound to the session shop', async () => {
  const sqls: Prisma.Sql[] = [];
  const now = Date.now();
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(now + 3_600_000),
        last_active_at: new Date(now),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: SHOP }),
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: null,
        store_scopes: ['*'],
        warehouse_scopes: ['*'],
      }),
    },
    warehouse: { findMany: async () => [] },
    branch: { findMany: async () => [] },
    billableEvent: { count: async () => 2 },
    billingAdjustment: { count: async ({ where }: any) => (where.kind === 'WAIVER' ? 1 : 0) },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = Prisma.sql(strings, ...values);
      sqls.push(sql);
      if (sql.sql.includes('unpriced_lines')) return [{ amount_vnd: 2000n, unpriced_lines: 0 }];
      return [row({}), row({ id: 'e2', billable_event_id: 'e2' })];
    },
    statementRow: { findMany: async () => [] },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => [BILLING_PERMISSION] };
  const svc = new UsageStatementService(db as any, rbac as any);
  const actor = { userId: 'u', merchantId: SHOP, sessionId: 's', role: 'OWNER' } as any;
  const result = await svc.statement(actor, { period: '2026-12', page_size: '1' });
  assert.deepEqual([result.data.totals.amount_vnd, result.data.totals.unpriced_lines], [2000, 0]);
  assert.deepEqual(
    result.data.lines.map((l) => l.amount_vnd),
    [1500, 1500]
  );
  const [ledger, totals] = sqls;
  for (const sql of [ledger, totals]) {
    // Both ledger branches and the version lookup filter by the session shop.
    assert.equal(sql.values.filter((v) => v === SHOP).length, 3);
    assert.match(
      sql.text,
      /v\.merchant_id = \$\d+::uuid AND v\.effective_from <= ledger\.billed_at/
    );
    assert.match(sql.text, /ORDER BY v\.effective_from DESC\s+LIMIT 1/);
  }
  // The sum covers the whole period: the totals query is not paged.
  assert.match(ledger.text, /LIMIT \$\d+ OFFSET \$\d+/);
  assert.doesNotMatch(totals.text, /OFFSET/);
});

test('AC-BIL-02-12 an amount that is not a safe integer fails closed, never rounded', () => {
  assert.equal(vnd(9_007_199_254_740_991n), 9_007_199_254_740_991);
  for (const bad of [9_007_199_254_740_993n, 2n ** 70n, 1.5, Number.NaN])
    assert.throws(() => vnd(bad), /Unknown billing price amount/);
  assert.throws(
    () => amountTotals({ amount_vnd: 2n ** 60n, unpriced_lines: 0 }),
    /Unknown billing price amount/
  );
  assert.throws(() => amountTotals(undefined), /Unknown billing price amount/);
  // A version row missing a column or with a negative price is never shown as a guess.
  for (const bad of [{ price_code: null }, { unit_price_vnd: -1 }, { price_effective_from: null }])
    assert.throws(() => linePrice({ ...priced(DEC), ...bad }, 1), /Unknown billing price amount/);
});
