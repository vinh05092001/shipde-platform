import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { registerFindingsPathGuard, rewriteFindingsPath } from './findings-path-guard';
import {
  FINDING_RULES,
  FINDING_TYPES,
  type FindingRecord,
  type FindingRow,
  type FindingType,
  MAX_FINDINGS,
} from './findings-view';
import { FindingsService } from './findings.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const OTHER_SHOP = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const STATEMENT = '01010101-0101-4101-8101-010101010101';
const AT = new Date('2026-12-01T08:00:00Z');

const shipment = {
  id: SHIPMENT,
  tracking_code: 'GHN123',
  order_code: 'ORD-1',
  carrier_code: 'GHN',
  branch_id: null,
  declared_weight_g: 500,
  charged_weight_g: 800,
  quoted_fee: 30000n,
  charged_fee: 42000n,
  cod_amount: 250000n,
  cod_collected: 240000n,
};

function row(over: Partial<FindingRow> = {}): FindingRow {
  return {
    statement_id: STATEMENT,
    line_number: 7,
    tracking_code: 'GHN123',
    fee_type: 'FREIGHT',
    charged_weight_g: 900,
    charged_fee: 45000n,
    cod_collected: 230000n,
    matched_shipment_id: SHIPMENT,
    statement: { merchant_id: SHOP },
    ...over,
  };
}

function finding(id: string, type: FindingRecord['type'], over: Partial<FindingRecord> = {}) {
  return {
    id: `00000000-0000-4000-8000-00000000000${id}`,
    type,
    amount: 15000n,
    status: 'OPEN' as const,
    created_at: AT,
    resolved_at: null,
    statement_row: null,
    ...over,
  };
}

/** A one-shop database: a WAREHOUSE user granted WH_A, the shipment stored at `wh`. */
function fixture(opts: {
  wh?: string;
  records?: FindingRecord[];
  total?: number;
  permissions?: string[];
  role?: string;
}) {
  const findingWheres: unknown[] = [];
  const rowWheres: unknown[] = [];
  const calls: string[] = [];
  // Stored as the database keeps them: a finding holds only its cited row's id.
  const stored = new Map<string, FindingRow & { id: string }>();
  const records = (opts.records ?? []).map(({ statement_row, ...r }, i) => {
    if (!statement_row) return { ...r, statement_row_id: null };
    const id = `row-${i}`;
    stored.set(id, { id, ...statement_row });
    return { ...r, statement_row_id: id };
  });
  const userRow = {
    role: opts.role ?? 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === undefined || where.merchant_id === SHOP ? userRow : null;
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter((r) =>
      where.OR.some((c) => c.id?.in.includes(r.id) || c.code?.in.includes(r.code))
    );
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: { findMany },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        calls.push('shipment');
        return where.id === SHIPMENT && where.merchant_id === SHOP
          ? { ...shipment, warehouse_id: opts.wh ?? WH_A }
          : null;
      },
    },
    discrepancy: {
      findMany: async ({ where, take }: { where: unknown; take: number }) => {
        findingWheres.push(where);
        return records.slice(0, take);
      },
      count: async ({ where }: { where: unknown }) => {
        findingWheres.push(where);
        return opts.total ?? records.length;
      },
    },
    statementRow: {
      findMany: async ({
        where,
      }: {
        where: { id: { in: string[] }; statement: { merchant_id: string } };
      }) => {
        rowWheres.push(where);
        return where.id.in.flatMap((id) => {
          const r = stored.get(id);
          return r && r.statement.merchant_id === where.statement.merchant_id ? [r] : [];
        });
      },
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    getActorPermissions: async () => opts.permissions ?? ['reconciliation:run_review_audit'],
  };
  const service = new FindingsService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, findingWheres, rowWheres, calls };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: { code: string; retryable: boolean } };
    return { status: err.getStatus(), ...body.error };
  }
  return null;
}

test('AC-AUD-07-01 a waybill with no finding answers an empty list, not an error', async () => {
  const f = fixture({});
  const view = await f.service.read(f.actor, SHIPMENT);
  assert.equal(view.tracking_code, 'GHN123');
  assert.equal(view.finding_count, 0);
  assert.equal(view.findings_truncated, false);
  assert.deepEqual(view.findings, []);
});

test('AC-AUD-07-01 every finding of the waybill is listed with its rule and evidence', async () => {
  const records = [
    finding('1', 'D1_WEIGHT', { statement_row: row() }),
    finding('2', 'D5_COD_MISMATCH', { statement_row: row(), amount: -20000n }),
    finding('3', 'D4_DUPLICATE', { statement_row: row({ line_number: 9 }) }),
    finding('4', 'D7_MISSING', { status: 'RESOLVED', resolved_at: AT }),
    finding('5', 'D6_OVERDUE_COD'),
  ];
  const f = fixture({ records });
  const view = await f.service.read(f.actor, SHIPMENT.toUpperCase());
  assert.equal(view.finding_count, 5);
  assert.deepEqual(
    view.findings.map((x) => [x.rule.code, x.rule.title]),
    records.map((r) => [r.type, FINDING_RULES[r.type as FindingType].title])
  );
  const [weight, cod, dup, missing, overdue] = view.findings;
  assert.deepEqual(weight.evidence, {
    metric: 'WEIGHT_G',
    expected: 500,
    observed: 900,
    observed_source: 'STATEMENT_ROW',
    statement_row: { statement_id: STATEMENT, line_number: 7, fee_type: 'FREIGHT' },
  });
  assert.equal(cod.amount_vnd, -20000);
  assert.deepEqual([cod.evidence.expected, cod.evidence.observed], [250000, 230000]);
  assert.deepEqual([dup.evidence.expected, dup.evidence.observed], [null, 45000]);
  assert.equal(dup.evidence.statement_row?.line_number, 9);
  assert.deepEqual(missing.evidence, {
    metric: 'STATEMENT_ROW',
    expected: null,
    observed: null,
    observed_source: null,
    statement_row: null,
  });
  assert.equal(missing.resolved_at, AT.toISOString());
  assert.deepEqual(
    [overdue.evidence.expected, overdue.evidence.observed, overdue.evidence.observed_source],
    [250000, 240000, 'SHIPMENT']
  );
});

test('AC-AUD-07-02 a row of another shop or another waybill is never shown as evidence', async () => {
  const records = [
    finding('1', 'D2_FREIGHT', { statement_row: row({ statement: { merchant_id: OTHER_SHOP } }) }),
    finding('2', 'D2_FREIGHT', {
      statement_row: row({ matched_shipment_id: WH_B, tracking_code: 'GHN999' }),
    }),
  ];
  const f = fixture({ records });
  const view = await f.service.read(f.actor, SHIPMENT);
  for (const x of view.findings) {
    assert.equal(x.evidence.statement_row, null);
    assert.deepEqual([x.evidence.expected, x.evidence.observed], [30000, 42000]);
    assert.equal(x.evidence.observed_source, 'SHIPMENT');
  }
  // Both the finding and its shipment are pinned to the session shop.
  for (const where of f.findingWheres)
    assert.deepEqual(where, {
      merchant_id: SHOP,
      shipment_id: SHIPMENT,
      shipment: { merchant_id: SHOP },
      type: { in: [...FINDING_TYPES] },
    });
});

test('AC-AUD-07-02 cited rows are read only through a statement of the session shop', async () => {
  const records = [
    finding('1', 'D2_FREIGHT', { statement_row: row() }),
    finding('2', 'D2_FREIGHT', { statement_row: row({ statement: { merchant_id: OTHER_SHOP } }) }),
  ];
  const f = fixture({ records });
  const view = await f.service.read(f.actor, SHIPMENT);
  assert.deepEqual(f.rowWheres, [
    { id: { in: ['row-0', 'row-1'] }, statement: { merchant_id: SHOP } },
  ]);
  assert.equal(view.findings[0].evidence.statement_row?.line_number, 7);
  assert.equal(view.findings[1].evidence.statement_row, null);
  // No cited row: no statement row read at all.
  const none = fixture({ records: [finding('1', 'D7_MISSING')] });
  await none.service.read(none.actor, SHIPMENT);
  assert.deepEqual(none.rowWheres, []);
});

test('D3 every rule takes observed from the eligible cited row, else from the shipment', async () => {
  const cited = row({ charged_fee: 47000n, cod_collected: 0n });
  const records = [
    finding('1', 'D6_OVERDUE_COD', { statement_row: cited }),
    finding('2', 'D4_DUPLICATE'),
    finding('3', 'D4_DUPLICATE', {
      statement_row: row({ statement: { merchant_id: OTHER_SHOP } }),
    }),
    finding('4', 'D4_DUPLICATE', { statement_row: cited }),
  ];
  const f = fixture({ records });
  const view = await f.service.read(f.actor, SHIPMENT);
  const ev = view.findings.map((x) => [
    x.evidence.expected,
    x.evidence.observed,
    x.evidence.observed_source,
  ]);
  assert.deepEqual(ev, [
    [250000, 0, 'STATEMENT_ROW'],
    [null, 42000, 'SHIPMENT'],
    [null, 42000, 'SHIPMENT'],
    [null, 47000, 'STATEMENT_ROW'],
  ]);
});

test('AC-AUD-07-02 another warehouse, an unknown or a malformed id is the same 404', async () => {
  for (const [wh, id] of [
    [WH_B, SHIPMENT],
    [WH_A, WH_B],
    [WH_A, 'invalid'],
  ]) {
    const f = fixture({ wh });
    const err = await failure(f.service.read(f.actor, id));
    assert.deepEqual([err?.status, err?.code], [404, 'RESOURCE_NOT_FOUND']);
  }
});

test('AC-AUD-07-03 without the audit permission, or as a platform session, 403 before any lookup', async () => {
  for (const opts of [{ permissions: ['order:view'] }, { role: 'PLATFORM_ADMIN' }]) {
    const f = fixture(opts);
    const err = await failure(f.service.read(f.actor, SHIPMENT));
    assert.equal(err?.status, 403);
    assert.deepEqual(f.calls, []);
  }
});

test('AC-AUD-07-01 more than 200 findings: the first 200 are listed and the total is kept', async () => {
  const records = Array.from({ length: MAX_FINDINGS }, () => finding('1', 'D2_FREIGHT'));
  const f = fixture({ records, total: MAX_FINDINGS + 3 });
  const view = await f.service.read(f.actor, SHIPMENT);
  assert.equal(view.findings.length, MAX_FINDINGS);
  assert.equal(view.finding_count, MAX_FINDINGS + 3);
  assert.equal(view.findings_truncated, true);
});

test('D5 a figure outside the safe integer range fails closed with a non-retryable 500', async () => {
  for (const bad of [
    finding('1', 'D2_FREIGHT', { amount: 2n ** 60n }),
    finding('1', 'D2_FREIGHT', { statement_row: row({ charged_fee: -1n }) }),
  ]) {
    const f = fixture({ records: [bad] });
    const err = await failure(f.service.read(f.actor, SHIPMENT));
    assert.deepEqual([err?.status, err?.code, err?.retryable], [500, 'INTERNAL_ERROR', false]);
  }
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('D6 an undecodable id is rewritten before the routes, keeping no raw value', () => {
  for (const raw of ['%FF', '%E0%A4%A', 'ab%ZZ'])
    assert.equal(
      rewriteFindingsPath(`/api/v1/shipments/${raw}/findings?x=1`),
      '/api/v1/shipments/invalid/findings?x=1'
    );
  const absolute = 'http://h/API/V1/Shipments/%FF/Findings/';
  assert.equal(rewriteFindingsPath(absolute), 'http://h/API/V1/Shipments/invalid/Findings/');
  const untouched = ['/api/v1/orders/%FF', '/api/v1/shipments/%FF/tracking'];
  for (const url of [`/api/v1/shipments/${SHIPMENT}/findings`, ...untouched])
    assert.equal(rewriteFindingsPath(url), url);
});

test('D6 the guard is registered before the global JSON parser and drains a GET body unread', () => {
  const order: string[] = [];
  const app = {
    use: (fn: { name?: string }) => void order.push(fn.name ?? ''),
    useBodyParser: () => void order.push('json'),
    set: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  assert.ok(order.indexOf('findingsPathGuard') > 0);
  assert.ok(order.indexOf('findingsPathGuard') < order.indexOf('json'));

  let guard: Middleware | undefined;
  registerFindingsPathGuard({ use: (fn: Middleware) => void (guard = fn) });
  const req = Object.assign(new EventEmitter(), {
    url: `/api/v1/shipments/${SHIPMENT}/findings`,
    readableEnded: false,
    resumed: false,
    resume() {
      this.resumed = true;
    },
  });
  let passed = 0;
  guard?.(req, {}, () => passed++);
  assert.equal(req.resumed, true);
  assert.equal(passed, 0, 'waits for the body to end');
  req.emit('end');
  req.emit('error', new Error('late'));
  assert.equal(passed, 1);
  const other = { url: '/api/v1/orders', readableEnded: false, resume: () => assert.fail() };
  guard?.(other, {}, () => passed++);
  assert.equal(passed, 2);
});
