import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import {
  registerAuditDashboardBodyDrain,
  rewriteAuditDashboardPath,
} from './audit-dashboard-body-drain';
import {
  auditDashboardFindingDetailItem,
  auditDashboardFindingItem,
  type DetailFindingInput,
  type DrillDownRow,
} from './audit-dashboard-drill-down-view';
import {
  dashboardFindingsQuery,
  dashboardSummaryQuery,
  utcMidnight,
} from './audit-dashboard-input';
import { AuditDashboardService } from './audit-dashboard.service';

const NOW = new Date('2026-12-05T10:00:00.000Z'); // 2026-12-05 17:00 ICT
const SHOP = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';
const SHIP = '33333333-3333-4333-8333-333333333333';
const OTHER_SHIP = '44444444-4444-4444-8444-444444444444';
const FINDING = '55555555-5555-4555-8555-555555555555';
const SIBLING = '66666666-6666-4666-8666-666666666666';
const STMT = '77777777-7777-4777-8777-777777777777';
const ROW = '88888888-8888-4888-8888-888888888888';
const CASE_ID = '99999999-9999-4999-8999-999999999999';
const CLAIM_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const USER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

function expectValidation(fn: () => unknown, field: string, secret?: string) {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const body = err.getResponse() as {
      error: { code: string; fields?: Array<{ field: string; code: string }> };
    };
    assert.equal(body.error.code, 'VALIDATION_ERROR');
    assert.ok(
      body.error.fields?.some((f) => f.field === field),
      `expected field ${field}, got ${JSON.stringify(body.error.fields)}`
    );
    if (secret) assert.doesNotMatch(JSON.stringify(body), new RegExp(secret));
    return true;
  });
}

test('AC-DASH-03-08 summary query stays unfiltered when empty and validates explicit period and carrier', () => {
  assert.deepEqual(dashboardSummaryQuery({}, NOW), {});

  const full = dashboardSummaryQuery(
    { from: '2026-11-01', to: '2026-11-30', carrier_code: 'VTP' },
    NOW
  );
  assert.equal(full.carrier_code, 'VIETTEL_POST');
  assert.equal(full.period?.from, '2026-11-01');
  assert.equal(full.period?.to, '2026-11-30');
  assert.equal(full.period?.start.toISOString(), '2026-10-31T17:00:00.000Z');
  assert.equal(full.period?.end.toISOString(), '2026-11-30T17:00:00.000Z');

  // Boundary dates in years 0000-0099 and 0000-01-01 stay valid and clamped to Prisma instants.
  const ancient = dashboardSummaryQuery({ to: '0000-01-01', carrier_code: 'JT_EXPRESS' }, NOW);
  assert.equal(ancient.carrier_code, 'JT');
  assert.equal(ancient.period?.from, '0000-01-01');
  assert.equal(ancient.period?.to, '0000-01-01');
  assert.equal(ancient.period?.start.toISOString(), '0000-01-01T00:00:00.000Z');
  assert.equal(utcMidnight('0099-06-01').toISOString(), '0099-06-01T00:00:00.000Z');

  // Unknown, repeated, prototype and out-of-range inputs fail closed without echo.
  expectValidation(
    () => dashboardSummaryQuery({ merchant_id: '0901234567' }, NOW),
    'query',
    '0901234567'
  );
  expectValidation(() => dashboardSummaryQuery({ page: '1' }, NOW), 'query');
  expectValidation(
    () => dashboardSummaryQuery({ carrier_code: 'toString' }, NOW),
    'carrier_code',
    'toString'
  );
  expectValidation(
    () => dashboardSummaryQuery({ carrier_code: ['GHN', 'GHTK'] }, NOW),
    'carrier_code'
  );
  expectValidation(
    () => dashboardSummaryQuery({ from: '2026-02-30', to: '2026-03-01' }, NOW),
    'from'
  );
  expectValidation(
    () => dashboardSummaryQuery({ from: '2026-12-02', to: '2026-12-01' }, NOW),
    'from'
  );
  expectValidation(
    () => dashboardSummaryQuery({ from: '2026-12-06', to: '2026-12-06' }, NOW),
    'from'
  );
  expectValidation(
    () => dashboardSummaryQuery({ from: '2026-01-01', to: '2026-06-01' }, NOW),
    'to'
  );
});

test('AC-DASH-03-08 findings query validates type, status, period, carrier and pagination', () => {
  const defaults = dashboardFindingsQuery({}, NOW);
  assert.deepEqual(defaults, { page: 1, page_size: 50 });

  const filtered = dashboardFindingsQuery(
    {
      from: '2026-11-10',
      to: '2026-11-20',
      carrier_code: 'GHN',
      type: 'D2_FREIGHT',
      status: 'CONFIRMED',
      page: '2',
      page_size: '25',
    },
    NOW
  );
  assert.equal(filtered.carrier_code, 'GHN');
  assert.equal(filtered.type, 'D2_FREIGHT');
  assert.equal(filtered.status, 'CONFIRMED');
  assert.equal(filtered.page, 2);
  assert.equal(filtered.page_size, 25);
  assert.equal(filtered.period?.from, '2026-11-10');

  expectValidation(
    () => dashboardFindingsQuery({ type: 'R1_RETURN_GOODS' }, NOW),
    'type',
    'R1_RETURN_GOODS'
  );
  expectValidation(() => dashboardFindingsQuery({ type: 'constructor' }, NOW), 'type');
  expectValidation(() => dashboardFindingsQuery({ status: 'UNKNOWN' }, NOW), 'status', 'UNKNOWN');
  expectValidation(() => dashboardFindingsQuery({ page: '0' }, NOW), 'page');
  expectValidation(() => dashboardFindingsQuery({ page_size: '201' }, NOW), 'page_size');
  expectValidation(() => dashboardFindingsQuery({ page: ['1', '2'] }, NOW), 'page');
  expectValidation(() => dashboardFindingsQuery({ merchant_id: OTHER }, NOW), 'query', OTHER);
});

function sampleInput(over: Partial<DetailFindingInput> = {}): DetailFindingInput {
  const statementRow: DrillDownRow = {
    id: ROW,
    statement_id: STMT,
    line_number: 12,
    tracking_code: 'GHN-001',
    fee_type: 'FREIGHT',
    charged_weight_g: 1500,
    charged_fee: 45_000n,
    cod_collected: 200_000n,
    match_status: 'MATCHED_EXACT',
    matched_shipment_id: SHIP,
    statement: {
      merchant_id: SHOP,
      period_start: new Date('2026-11-01T00:00:00.000Z'),
      period_end: new Date('2026-11-30T00:00:00.000Z'),
      checksum: 'a'.repeat(64),
      status: 'RECONCILED',
      created_at: new Date('2026-12-01T01:00:00.000Z'),
    },
  };
  return {
    id: FINDING,
    type: 'D2_FREIGHT',
    status: 'CONFIRMED',
    amount: 15_000n,
    created_at: new Date('2026-12-02T03:00:00.000Z'),
    resolved_at: null,
    shipment: {
      id: SHIP,
      tracking_code: 'GHN-001',
      order_code: 'ORD-001',
      carrier_code: 'GHN',
      current_status: 'DELIVERED',
      branch_id: 'BR-1',
      warehouse_id: 'WH-1',
      declared_weight_g: 1000,
      charged_weight_g: 1400,
      quoted_fee: 30_000n,
      charged_fee: 40_000n,
      cod_amount: 200_000n,
      cod_collected: 200_000n,
      delivered_at: new Date('2026-11-28T05:00:00.000Z'),
      created_at: new Date('2026-11-25T05:00:00.000Z'),
    },
    statement_row: statementRow,
    finding_case: {
      id: CASE_ID,
      merchant_id: SHOP,
      discrepancy_id: FINDING,
      status: 'INTERNALLY_VERIFIED',
      suspected_vnd: 15_000n,
      verified_vnd: 15_000n,
      accepted_vnd: null,
      received_vnd: null,
      opened_by: USER,
      opened_at: new Date('2026-12-02T04:00:00.000Z'),
    },
    claims: [
      {
        id: CLAIM_ID,
        merchant_id: SHOP,
        shipment_id: SHIP,
        discrepancy_id: FINDING,
        status: 'ACCEPTED',
        claim_type: 'FEE',
        requested_amount: 15_000n,
        accepted_amount: 12_000n,
        recovered_amount: 0n,
        created_at: new Date('2026-12-03T01:00:00.000Z'),
      },
    ],
    ...over,
  };
}

test('AC-DASH-03-09 finding item preserves lineage, four separate case money levels and fail-closed VND', () => {
  const item = auditDashboardFindingItem(SHOP, sampleInput());
  assert.equal(item.finding.finding_id, FINDING);
  assert.equal(item.finding.rule.code, 'D2_FREIGHT');
  assert.equal(item.finding.amount_vnd, 15_000);
  assert.equal(item.finding.evidence.expected, 30_000);
  assert.equal(item.finding.evidence.observed, 45_000);
  assert.equal(item.finding.evidence.observed_source, 'STATEMENT_ROW');
  assert.deepEqual(item.lineage.statement_row, {
    statement_row_id: ROW,
    statement_id: STMT,
    line_number: 12,
    fee_type: 'FREIGHT',
    match_status: 'MATCHED_EXACT',
    statement_period_start: '2026-11-01',
    statement_period_end: '2026-11-30',
    statement_checksum: 'a'.repeat(64),
    statement_status: 'RECONCILED',
    statement_created_at: '2026-12-01T01:00:00.000Z',
  });
  assert.deepEqual(item.case, {
    case_id: CASE_ID,
    status: 'INTERNALLY_VERIFIED',
    opened_by: USER,
    opened_at: '2026-12-02T04:00:00.000Z',
    money_levels: {
      suspected_vnd: 15_000,
      verified_vnd: 15_000,
      accepted_vnd: null,
      received_vnd: null,
    },
  });
  assert.equal(item.claims.length, 1);
  assert.equal(item.claims[0].accepted_amount_vnd, 12_000);
  assert.equal(item.claims[0].recovered_amount_vnd, 0);

  // Unsafe integer VND throws RangeError (non-retryable 500 via AuditDashboardFilter).
  assert.throws(
    () => auditDashboardFindingItem(SHOP, sampleInput({ amount: 2n ** 60n })),
    RangeError
  );
  assert.throws(
    () =>
      auditDashboardFindingItem(
        SHOP,
        sampleInput({
          finding_case: { ...sampleInput().finding_case!, verified_vnd: -1n },
        })
      ),
    RangeError
  );
});

test('AC-DASH-03-11 foreign statement row, foreign case and foreign/wrong-shipment claim are stripped', () => {
  const base = sampleInput();
  const item = auditDashboardFindingItem(SHOP, {
    ...base,
    statement_row: {
      ...base.statement_row!,
      statement: { ...base.statement_row!.statement, merchant_id: OTHER },
    },
    finding_case: { ...base.finding_case!, merchant_id: OTHER },
    claims: [
      { ...base.claims[0], merchant_id: OTHER },
      { ...base.claims[0], id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', shipment_id: OTHER_SHIP },
    ],
  });
  // Foreign statement row cannot supply observed amount or lineage; falls back to shipment figure.
  assert.equal(item.lineage.statement_row, null);
  assert.equal(item.finding.evidence.statement_row, null);
  assert.equal(item.finding.evidence.observed, 40_000);
  assert.equal(item.finding.evidence.observed_source, 'SHIPMENT');
  assert.equal(item.case, null);
  assert.deepEqual(item.claims, []);

  // Same-tenant statement row belonging to a different waybill is also excluded.
  const wrongWaybill = auditDashboardFindingItem(SHOP, {
    ...base,
    statement_row: {
      ...base.statement_row!,
      tracking_code: 'GHN-OTHER',
      matched_shipment_id: OTHER_SHIP,
    },
  });
  assert.equal(wrongWaybill.lineage.statement_row, null);
  assert.equal(wrongWaybill.finding.evidence.statement_row, null);
});

test('AC-DASH-03-10 detail view includes sibling findings on the same waybill without collapsing', () => {
  const base = sampleInput();
  const detail = auditDashboardFindingDetailItem(
    SHOP,
    base,
    [
      {
        id: SIBLING,
        type: 'D1_WEIGHT',
        status: 'OPEN',
        amount: 25_000n,
        created_at: new Date('2026-12-02T03:05:00.000Z'),
        resolved_at: null,
        statement_row: base.statement_row,
      },
    ],
    1
  );
  assert.equal(detail.finding.finding_id, FINDING);
  assert.equal(detail.sibling_finding_count, 1);
  assert.equal(detail.sibling_findings_truncated, false);
  assert.equal(detail.sibling_findings[0].finding_id, SIBLING);
  assert.equal(detail.sibling_findings[0].rule.code, 'D1_WEIGHT');
});

type Call = { model: string; op: string; args: Record<string, unknown> };

function makeService(role: string, permissions: string[], opts: { found?: boolean } = {}) {
  const calls: Call[] = [];
  const record =
    (model: string, op: string, result: unknown) => async (args: Record<string, unknown>) => {
      calls.push({ model, op, args });
      return result;
    };
  const agg = {
    _count: { _all: 0 },
    _sum: { amount: null, accepted_amount: null, recovered_amount: null },
  };
  const findingRow = {
    id: FINDING,
    type: 'D2_FREIGHT',
    status: 'CONFIRMED',
    amount: 15_000n,
    created_at: new Date('2026-12-02T03:00:00.000Z'),
    resolved_at: null,
    statement_row_id: ROW,
    shipment_id: SHIP,
    shipment: sampleInput().shipment,
  };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: SHOP, role, custom_role_id: null }),
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: [] }),
    },
    branch: { findMany: async () => [] },
    warehouse: { findMany: async () => [] },
    shipment: { groupBy: record('shipment', 'groupBy', []) },
    discrepancy: {
      groupBy: record('discrepancy', 'groupBy', []),
      aggregate: record('discrepancy', 'aggregate', agg),
      count: record('discrepancy', 'count', opts.found === false ? 0 : 1),
      findMany: record('discrepancy', 'findMany', opts.found === false ? [] : [findingRow]),
      findFirst: record('discrepancy', 'findFirst', opts.found === false ? null : findingRow),
    },
    claim: {
      aggregate: record('claim', 'aggregate', agg),
      findMany: record('claim', 'findMany', []),
    },
    findingCase: { findMany: record('findingCase', 'findMany', []) },
    statementRow: {
      groupBy: record('statementRow', 'groupBy', []),
      findMany: record('statementRow', 'findMany', []),
    },
    carrierStatementImportLine: { groupBy: record('importLine', 'groupBy', []) },
  };
  const db = {
    $transaction: async (fn: (t: unknown) => unknown) => fn(tx),
  };
  const rbac = { getActorPermissions: async () => permissions };
  const svc = new AuditDashboardService(db as never, rbac as never);
  const actor = {
    userId: USER,
    merchantId: SHOP,
    sessionId: 'sess-1',
    role: role as never,
    customRoleId: null,
  };
  return { svc, actor, calls };
}

test('AC-DASH-03-08 summary filters propagate merchant, period, carrier and D1-D7 types to every query', async () => {
  const { svc, actor, calls } = makeService('OWNER', ['reconciliation:run_review_audit']);
  const q = dashboardSummaryQuery(
    { from: '2026-11-01', to: '2026-11-30', carrier_code: 'GHN' },
    NOW
  );
  await svc.summary(actor, q);
  const text = json(calls);
  assert.match(text, /"carrier_code":"GHN"/);
  assert.match(text, /"2026-10-31T17:00:00\.000Z"/);
  assert.match(text, /"2026-11-30T17:00:00\.000Z"/);
  assert.match(text, /"period_start":\{"lte":"2026-11-30T00:00:00\.000Z"\}/);
  assert.match(text, /"period_end":\{"gte":"2026-11-01T00:00:00\.000Z"\}/);
  for (const c of calls) assert.match(json(c.args.where), new RegExp(`"merchant_id":"${SHOP}"`));
});

test('AC-DASH-03-11/12 listFindings and getFinding enforce merchant + shipment scope, Ops manager V and indistinguishable 404', async () => {
  const ops = makeService('OPS_CSKH', ['reconciliation:view_audit']);
  const list = await ops.svc.listFindings(
    ops.actor,
    dashboardFindingsQuery({ carrier_code: 'GHN' }, NOW)
  );
  assert.equal(list.items.length, 1);
  assert.equal(list.total, 1);
  assert.equal(list.has_more, false);
  const discWhere = json(
    ops.calls.find((c) => c.model === 'discrepancy' && c.op === 'findMany')?.args.where
  );
  assert.match(discWhere, new RegExp(`"merchant_id":"${SHOP}"`));
  assert.match(discWhere, /"warehouse_id":\{"in":\[\]\}/);
  assert.match(discWhere, /"carrier_code":"GHN"/);

  // Malformed or missing/out-of-scope id returns the same 404 RESOURCE_NOT_FOUND.
  const missing = makeService('OWNER', ['reconciliation:run_review_audit'], { found: false });
  for (const id of ['not-a-uuid', FINDING]) {
    await assert.rejects(
      missing.svc.getFinding(missing.actor, id),
      (err: unknown) =>
        err instanceof CanonicalApiException &&
        err.getStatus() === 404 &&
        (err.getResponse() as { error: { code: string } }).error.code === 'RESOURCE_NOT_FOUND'
    );
  }

  // Platform session is refused with 403 before touching any finding.
  const platform = makeService('PLATFORM_ADMIN', ['reconciliation:run_review_audit']);
  await assert.rejects(
    platform.svc.listFindings(platform.actor, dashboardFindingsQuery({}, NOW)),
    (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 403
  );
  assert.equal(platform.calls.length, 0);
});

test('AC-DASH-03-12 branch-scoped reader enforces branch_id scope and serialization abort yields retryable 503', async () => {
  const branchId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const calls: Call[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({
        status: 'active',
        merchant_id: SHOP,
        role: 'ACCOUNTANT',
        custom_role_id: null,
      }),
      findFirst: async () => ({ store_scopes: [branchId], warehouse_scopes: ['*'] }),
    },
    branch: { findMany: async () => [{ id: branchId, code: 'BR-HN' }] },
    warehouse: { findMany: async () => [] },
    discrepancy: {
      count: async (args: Record<string, unknown>) => {
        calls.push({ model: 'discrepancy', op: 'count', args });
        return 0;
      },
      findMany: async (args: Record<string, unknown>) => {
        calls.push({ model: 'discrepancy', op: 'findMany', args });
        return [];
      },
    },
  };
  const svc = new AuditDashboardService(
    { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) } as never,
    { getActorPermissions: async () => ['reconciliation:run_review_audit'] } as never
  );
  const actor = {
    userId: USER,
    merchantId: SHOP,
    sessionId: 'sess-br',
    role: 'ACCOUNTANT' as never,
    customRoleId: null,
  };
  await svc.listFindings(actor, dashboardFindingsQuery({}, NOW));
  const where = json(calls.find((c) => c.op === 'findMany')?.args.where);
  assert.match(where, /"branch_id":\{"in":\["dddddddd-dddd-4ddd-8ddd-dddddddddddd","BR-HN"\]\}/);

  // PostgreSQL serialization failure (P2034) maps to retryable 503 SERVICE_UNAVAILABLE.
  const failing = new AuditDashboardService(
    {
      $transaction: async () => {
        throw Object.assign(new Error('could not serialize access'), { code: 'P2034' });
      },
    } as never,
    { getActorPermissions: async () => ['reconciliation:run_review_audit'] } as never
  );
  await assert.rejects(
    failing.listFindings(actor, dashboardFindingsQuery({}, NOW)),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 503 &&
      (err.getResponse() as { error: { code: string; retryable: boolean } }).error.retryable ===
        true
  );
});

test('AC-DASH-03-10 path guard rewrites undecodable finding id and drains GET bodies on all dashboard routes', () => {
  assert.equal(
    rewriteAuditDashboardPath('/api/v1/audit-dashboard/findings/%FF'),
    '/api/v1/audit-dashboard/findings/invalid'
  );
  assert.equal(
    rewriteAuditDashboardPath(`/api/v1/audit-dashboard/findings/${FINDING}?x=1`),
    `/api/v1/audit-dashboard/findings/${FINDING}?x=1`
  );

  let middleware: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
  registerAuditDashboardBodyDrain({
    use: (fn: (req: unknown, res: unknown, next: () => void) => void) => {
      middleware = fn;
    },
  });
  assert.ok(middleware);
  for (const url of [
    '/api/v1/audit-dashboard?from=2026-11-01',
    '/api/v1/audit-dashboard/findings?type=D1_WEIGHT',
    '/api/v1/audit-dashboard/findings/%FF',
  ]) {
    const req = Object.assign(new EventEmitter(), {
      url,
      readableEnded: false,
      resumed: false,
      resume() {
        req.resumed = true;
        req.emit('end');
      },
    });
    let nextCalled = false;
    middleware!(req, {}, () => {
      nextCalled = true;
    });
    assert.equal(req.resumed, true, `expected drain for ${url}`);
    assert.equal(nextCalled, true, `expected next() for ${url}`);
    if (url.includes('%FF')) assert.equal(req.url, '/api/v1/audit-dashboard/findings/invalid');
  }
});
