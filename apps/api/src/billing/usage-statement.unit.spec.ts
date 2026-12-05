import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { BILLING_PERMISSION } from './billing.service';
import { ledgerLine, type LedgerRow, usageQuery, usageTotals } from './usage-ledger';
import { registerUsageRequestGuard } from './usage-request-guard';
import { UsageStatementService } from './usage-statement.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const EVENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const ROW = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';

const row = (over: Partial<LedgerRow>): LedgerRow => ({
  kind: 'CHARGE',
  id: EVENT,
  occurred_at: new Date('2026-12-02T03:00:00.000Z'),
  billable_event_id: EVENT,
  waybill: 'W1',
  carrier_account_id: 'acc',
  shipment_id: 'ship',
  statement_id: 'st',
  statement_row_id: ROW,
  billed_at: new Date('2026-12-02T03:00:00.000Z'),
  reason_code: null,
  price_version_id: null,
  price_code: null,
  unit_price_vnd: null,
  price_effective_from: null,
  ...over,
});

function rejects400(fn: () => unknown, field: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const body = JSON.stringify(err.getResponse());
    assert.match(body, /VALIDATION_ERROR/);
    assert.match(body, new RegExp(`"field":"${field}"`));
    assert.doesNotMatch(body, /1999|2026-13|abc/);
    return true;
  });
}

test('AC-BIL-02-01 a period is one calendar month at 00:00 Vietnam time', () => {
  const q = usageQuery({ period: '2026-12' });
  assert.equal(q.from.toISOString(), '2026-11-30T17:00:00.000Z');
  assert.equal(q.to.toISOString(), '2026-12-31T17:00:00.000Z');
  assert.deepEqual([q.page, q.page_size], [1, 50]);
  const jan = usageQuery({ period: '2027-01', page: '3', page_size: '200' });
  assert.equal(jan.from.toISOString(), '2026-12-31T17:00:00.000Z');
  assert.deepEqual([jan.page, jan.page_size], [3, 200]);
});

test('AC-BIL-02-01 each line explains its charge or adjustment and repeats the evidence', () => {
  const numbers = new Map([[ROW, 7]]);
  const charge = ledgerLine(row({}), numbers);
  assert.deepEqual(
    [charge.kind, charge.units, charge.reason_code, charge.evidence.line_number],
    ['CHARGE', 1, 'FIRST_CONCLUSIVE_AUDIT', 7]
  );
  const waiver = ledgerLine(
    row({
      kind: 'WAIVER',
      id: 'adj',
      reason_code: 'AUDIT_REVERSED',
      billed_at: new Date('2026-11-20T00:00:00.000Z'),
    }),
    new Map()
  );
  assert.deepEqual(
    [waiver.units, waiver.reason_code, waiver.billable_event_id, waiver.evidence.line_number],
    [-1, 'AUDIT_REVERSED', EVENT, null]
  );
  assert.equal(waiver.evidence.billed_at, '2026-11-20T00:00:00.000Z');
  assert.equal(
    ledgerLine(row({ kind: 'REINSTATEMENT', reason_code: 'CORRECTION' }), numbers).units,
    1
  );
  // Unknown kinds or reasons fail closed instead of being priced as a guess.
  for (const bad of [
    { kind: 'REFUND', reason_code: 'GOODWILL' },
    { kind: 'WAIVER', reason_code: 'X' },
  ])
    assert.throws(() => ledgerLine(row(bad), numbers), /Unknown billing ledger row/);
  assert.deepEqual(usageTotals(3, 4, 1), {
    charged_waybills: 3,
    waived: 4,
    reinstated: 1,
    net_units: 0,
  });
});

test('AC-BIL-02-02 a malformed query is refused by field name, never echoing the value', () => {
  for (const period of [undefined, '2026-13', '1999-12', '2026-1', ['2026-12', '2026-11'], 'abc'])
    rejects400(() => usageQuery(period === undefined ? {} : { period }), 'period');
  for (const page of ['0', '-1', '1e3', '100001', ['1', '2']])
    rejects400(() => usageQuery({ period: '2026-12', page }), 'page');
  for (const page_size of ['0', '201', '2.5'])
    rejects400(() => usageQuery({ period: '2026-12', page_size }), 'page_size');
});

type Opts = { role?: string; perms?: string[]; warehouses?: string[]; customRoleId?: string };

function service(opts: Opts) {
  const raw: unknown[][] = [];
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
        role: opts.role ?? 'ACCOUNTANT',
        custom_role_id: opts.customRoleId ?? null,
        store_scopes: ['*'],
        warehouse_scopes: opts.warehouses ?? ['*'],
      }),
    },
    warehouse: { findMany: async () => [{ id: 'wh-a', code: 'WH-A' }] },
    branch: { findMany: async () => [] },
    billableEvent: { count: async () => 1 },
    billingAdjustment: {
      count: async ({ where }: any) => (where.kind === 'WAIVER' ? 1 : 0),
    },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // Prisma flattens the nested ledger and price fragments the same way.
      const sql = Prisma.sql(strings, ...values);
      raw.push(sql.values);
      if (sql.sql.includes('unpriced_lines')) return [{ amount_vnd: 0n, unpriced_lines: 2 }];
      return [row({}), row({ kind: 'WAIVER', id: 'adj', reason_code: 'GOODWILL' })];
    },
    statementRow: {
      findMany: async ({ where }: any) => {
        assert.deepEqual(where.statement, { merchant_id: SHOP });
        return [{ id: ROW, line_number: 2 }];
      },
    },
  };
  const db = {
    extended: {
      $transaction: async (run: (t: unknown) => unknown, o: any) => {
        assert.equal(o.isolationLevel, 'RepeatableRead');
        return run(tx);
      },
    },
  };
  const rbac = { getActorPermissions: async () => opts.perms ?? [BILLING_PERMISSION] };
  const svc = new UsageStatementService(db as any, rbac as any);
  const actor = { userId: USER, merchantId: SHOP, sessionId: 'sid', role: 'ACCOUNTANT' } as any;
  return { svc, actor, raw };
}

async function forbidden(promise: Promise<unknown>) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 403);
    return true;
  });
}

test('AC-BIL-02-03 only a shop-wide reader with the billing permission reads the statement', async () => {
  const ok = service({});
  const result = await ok.svc.statement(ok.actor, { period: '2026-12', page_size: '10' });
  assert.deepEqual(result.data.totals, {
    charged_waybills: 1,
    waived: 1,
    reinstated: 0,
    net_units: 0,
    amount_vnd: null,
    unpriced_lines: 2,
  });
  assert.equal(result.total, 2);
  assert.equal(result.data.lines[0].evidence.line_number, 2);
  // The ledger query is bound to the session shop (both branches and the price lookup) and the
  // period bounds, then paged.
  const values = ok.raw[0];
  assert.equal(values.filter((v) => v === SHOP).length, 3);
  assert.ok(values.includes('2026-11-30T17:00:00.000Z') && values.includes(10));
  // Denied before the query is validated: a bad period still gets 403, never 400.
  await forbidden(service({ perms: ['order:view'] }).svc.statement(ok.actor, { period: 'bad' }));
  await forbidden(
    service({ role: 'PLATFORM_ADMIN' }).svc.statement(ok.actor, { period: '2026-12' })
  );
  // A warehouse-scoped accountant would see other warehouses' waybills: refused.
  const scoped = service({ warehouses: ['WH-A'] });
  await forbidden(scoped.svc.statement(scoped.actor, { period: '2026-12' }));
  assert.equal(scoped.raw.length, 0);
  // The system Owner is unscoped.
  const owner = service({ role: 'OWNER', warehouses: [] });
  assert.equal((await owner.svc.statement(owner.actor, { period: '2026-12' })).total, 2);
});

test('AC-BIL-02-04 a body is refused unread with the canonical 400', () => {
  let mw: any;
  registerUsageRequestGuard({ use: (fn: unknown) => (mw = fn) });
  const run = (path: string, headers: Record<string, string>) => {
    const res = {
      status: 0,
      body: '',
      writeHead: (s: number) => (res.status = s),
      end: (b: string) => (res.body = b),
    };
    let passed = false;
    mw(
      { method: 'GET', path, url: path, headers, resume: () => undefined },
      res,
      () => (passed = true)
    );
    return { passed, res };
  };
  const path = '/api/v1/billing/usage-statement';
  for (const length of ['0', '00'])
    assert.equal(run(path, { 'content-length': length }).passed, true);
  assert.equal(run('/api/v1/orders', { 'content-length': '2' }).passed, true);
  const bodies: Record<string, string>[] = [
    { 'content-length': '2' },
    { 'transfer-encoding': 'chunked' },
  ];
  for (const headers of bodies) {
    const { passed, res } = run('/API/V1/Billing/Usage-Statement/', headers);
    assert.equal(passed, false);
    assert.equal(res.status, 400);
    assert.match(res.body, /"field":"body","code":"NOT_ALLOWED"/);
  }
});
