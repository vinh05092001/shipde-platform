import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { dashboardQuery, dashboardView, type DashboardReads } from './audit-dashboard-view';
import { AuditDashboardGuard } from './audit-dashboard.controller';
import { AuditDashboardFilter } from './audit-dashboard.filter';
import { AuditDashboardService } from './audit-dashboard.service';

const none = { count: 0, amount: null };
const reads = (over: Partial<DashboardReads> = {}): DashboardReads => ({
  quality: { statementRows: [], importLines: [] },
  statuses: [],
  findings: [],
  money: { suspected: none, verified: none, carrier_accepted: none, bank_received: none },
  ...over,
});

test('AC-DASH-03-01 every status and finding type is listed, zero included, in a fixed order', () => {
  const view = dashboardView(
    reads({
      quality: {
        statementRows: [
          { key: 'MATCHED_EXACT', count: 4 },
          { key: 'UNMATCHED', count: 2 },
        ],
        importLines: [
          { key: 'VALID', count: 9 },
          { key: 'ERROR', count: 1 },
        ],
      },
      statuses: [
        { key: 'DELIVERED', count: 3 },
        { key: 'LOST', count: 1 },
      ],
      findings: [
        { type: 'D1_WEIGHT', status: 'OPEN', count: 2 },
        { type: 'D1_WEIGHT', status: 'CARRIED_FORWARD', count: 1 },
        { type: 'D1_WEIGHT', status: 'RESOLVED', count: 5 },
        { type: 'D7_MISSING', status: 'WAIVED', count: 1 },
      ],
    })
  );
  assert.deepEqual(view.data_quality, {
    statement_rows: { matched_exact: 4, matched_fuzzy: 0, unmatched: 2, ambiguous: 0 },
    import_lines: { valid: 9, warning: 0, error: 1 },
  });
  assert.equal(view.shipment_statuses.length, 10);
  assert.deepEqual(view.shipment_statuses[0], { status: 'DRAFT', count: 0 });
  assert.deepEqual(view.shipment_statuses[4], { status: 'DELIVERED', count: 3 });
  assert.deepEqual(view.shipment_statuses[8], { status: 'LOST', count: 1 });
  assert.equal(view.findings.length, 7);
  assert.deepEqual(view.findings[0], { type: 'D1_WEIGHT', open_count: 3, closed_count: 5 });
  assert.deepEqual(view.findings[6], { type: 'D7_MISSING', open_count: 0, closed_count: 1 });
});

test('AC-DASH-03-02 the four money levels stay separate integer VND and never round', () => {
  const view = dashboardView(
    reads({
      money: {
        suspected: { count: 2, amount: 150_000n },
        verified: { count: 1, amount: 40_000n },
        carrier_accepted: { count: 1, amount: 30_000n },
        bank_received: none,
      },
    })
  );
  assert.deepEqual(view.money_levels, {
    suspected: { count: 2, amount_vnd: 150_000 },
    verified: { count: 1, amount_vnd: 40_000 },
    carrier_accepted: { count: 1, amount_vnd: 30_000 },
    bank_received: { count: 0, amount_vnd: 0 },
  });
  // A sum that cannot be shown exactly fails the request instead of being rounded.
  assert.throws(
    () =>
      dashboardView(
        reads({ money: { ...reads().money, verified: { count: 1, amount: 2n ** 60n } } })
      ),
    RangeError
  );
});

test('AC-DASH-03-03 any query parameter is refused without echoing it', () => {
  assert.equal(dashboardQuery({}), undefined);
  for (const q of [{ merchant_id: '0901234567' }, { page: '1' }, { '': 'x' }]) {
    assert.throws(
      () => dashboardQuery(q),
      (err: unknown) => {
        assert.ok(err instanceof CanonicalApiException);
        const body = err.getResponse() as { error: { code: string; fields: { field: string }[] } };
        assert.equal(body.error.code, 'VALIDATION_ERROR');
        assert.equal(body.error.fields[0].field, 'query');
        assert.doesNotMatch(JSON.stringify(body), /0901234567|merchant_id/);
        return true;
      }
    );
  }
});

const json = (v: unknown) =>
  JSON.stringify(v, (_k, x) => (typeof x === 'bigint' ? x.toString() : x));

type Call = { model: string; args: { where: Record<string, unknown> } };

/** A database double: valid session and user, the given role and permissions, recorded reads. */
function service(role: string, permissions: string[]) {
  const calls: Call[] = [];
  const record = (model: string, result: unknown) => async (args: Call['args']) => {
    calls.push({ model, args });
    return result;
  };
  const agg = {
    _count: { _all: 0 },
    _sum: { amount: null, accepted_amount: null, recovered_amount: null },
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
      findUnique: async () => ({ status: 'active', merchant_id: 'm', role, custom_role_id: null }),
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: [] }),
    },
    branch: { findMany: async () => [] },
    warehouse: { findMany: async () => [] },
    shipment: {
      groupBy: record('shipment', [{ current_status: 'DELIVERED', _count: { _all: 2 } }]),
    },
    discrepancy: { groupBy: record('discrepancy', []), aggregate: record('discrepancy', agg) },
    claim: { aggregate: record('claim', agg) },
    statementRow: { groupBy: record('statementRow', []) },
    carrierStatementImportLine: { groupBy: record('importLine', []) },
  };
  let isolation: unknown;
  const db = {
    $transaction: async (fn: (t: unknown) => unknown, opts: { isolationLevel: string }) => {
      isolation = opts.isolationLevel;
      return fn(tx);
    },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const svc = new AuditDashboardService(db as never, rbac as never);
  const actor = {
    userId: 'u',
    merchantId: 'm',
    sessionId: 's',
    role: role as never,
    customRoleId: null,
  };
  return { run: () => svc.summary(actor), calls, isolation: () => isolation };
}

test('AC-DASH-03-04 every read is tenant-scoped in one RepeatableRead snapshot', async () => {
  const s = service('OWNER', ['reconciliation:run_review_audit']);
  const view = await s.run();
  assert.equal(s.isolation(), 'RepeatableRead');
  assert.deepEqual(view.shipment_statuses[4], { status: 'DELIVERED', count: 2 });
  assert.notEqual(view.data_quality, null);
  assert.deepEqual([...new Set(s.calls.map((c) => c.model))].sort(), [
    'claim',
    'discrepancy',
    'importLine',
    'shipment',
    'statementRow',
  ]);
  for (const c of s.calls) assert.match(json(c.args.where), /"merchant_id":"m"/);
});

test('AC-DASH-03-05 a scoped reader gets shipment-scoped findings and no data quality', async () => {
  const s = service('ACCOUNTANT', ['reconciliation:run_review_audit']);
  const view = await s.run();
  assert.equal(view.data_quality, null);
  assert.equal(
    s.calls.some((c) => c.model === 'statementRow' || c.model === 'importLine'),
    false
  );
  for (const c of s.calls.filter((x) => x.model === 'discrepancy' || x.model === 'claim'))
    assert.ok(
      (c.args.where.shipment as { is: unknown }).is,
      `${c.model} must follow shipment scope`
    );
  // An empty warehouse grant leaves `in: []`, which matches nothing (empty scope denies).
  assert.match(json(s.calls[0].args.where), /"warehouse_id":\{"in":\[\]\}/);
});

test('AC-DASH-03-04 findings and claims count only through a shipment of the session shop', async () => {
  // A stored row's merchant_id alone is not enough: its shipment FK is by id only, so a row of shop m
  // linked to another shop's shipment must not count. Holds for tenant-wide and scoped readers.
  for (const role of ['OWNER', 'ACCOUNTANT']) {
    const s = service(role, ['reconciliation:run_review_audit']);
    await s.run();
    const linked = s.calls.filter((x) => x.model === 'discrepancy' || x.model === 'claim');
    assert.equal(linked.length, 5);
    for (const c of linked) {
      const shipment = (c.args.where.shipment as { is?: unknown } | undefined)?.is;
      assert.ok(shipment, `${role} ${c.model} must be read through its shipment`);
      assert.match(json(shipment), /"merchant_id":"m"/, `${role} ${c.model} shipment shop`);
    }
  }
});

test('AC-DASH-03-06 the RBAC matrix view grant (Ops manager V) reads the dashboard', async () => {
  const s = service('OPS_CSKH', ['reconciliation:view_audit']);
  const view = await s.run();
  assert.equal(view.data_quality, null);
  assert.ok(s.calls.length > 0);
});

test('AC-DASH-03-06 a reader without the audit grant or a platform session is refused', async () => {
  for (const [role, perms] of [
    ['WAREHOUSE', []],
    ['PLATFORM_ADMIN', ['reconciliation:run_review_audit']],
  ] as const) {
    const s = service(role, [...perms]);
    await assert.rejects(
      s.run(),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 403
    );
    assert.equal(s.calls.length, 0);
  }
});

test('AC-DASH-03-06 the route admits either the audit action or the view grant, nothing else', async () => {
  for (const [perms, ok] of [
    [['reconciliation:run_review_audit'], true],
    [['reconciliation:view_audit'], true],
    [['audit:view', 'order:view'], false],
  ] as const) {
    const req: Record<string, unknown> = {};
    const rbac = {
      assertPlatformSeedReady: () => undefined,
      resolveActorFromSession: async () => ({ userId: 'u', merchantId: 'm' }),
      getActorPermissions: async () => [...perms],
    };
    const ctx = { switchToHttp: () => ({ getRequest: () => req }) } as never;
    const guard = new AuditDashboardGuard(rbac as never).canActivate(ctx);
    if (ok) assert.equal(await guard, true);
    else
      await assert.rejects(guard, (e: unknown) => (e as CanonicalApiException).getStatus() === 403);
    assert.equal(req.actorContext !== undefined, ok);
  }
});

function run(exception: unknown, correlationId = 'corr-unit-1') {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    { headers: {} };
  const res = {
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
      sent.body = JSON.parse(text);
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new AuditDashboardFilter().catch(exception, host);
  return sent;
}

test('AC-DASH-03-07 errors are canonical, uncached and never carry detail', () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => void logged.push(line);
  try {
    const crash = run(new RangeError('SECRET-MARKER 2^60'), '0901234567');
    assert.equal(crash.status, 500);
    assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
    // An unsafe money sum is not retryable; another unexpected failure is.
    assert.equal((crash.body?.error as { retryable: boolean }).retryable, false);
    assert.equal((run(new TypeError('x')).body?.error as { retryable: boolean }).retryable, true);
    assert.equal(crash.headers['cache-control'], 'private, no-store');
    assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER/);
    assert.equal(logged.length, 2);
    assert.doesNotMatch(logged[0], /SECRET-MARKER|0901234567/);
    assert.match(logged[0], /RangeError/);
    const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
    assert.equal((session.body?.error as { next_action: string }).next_action, 'LOGIN');
    const unavailable = run(new CanonicalApiException(503, 'RBAC_SEED_PENDING', 'x', true));
    assert.equal(unavailable.status, 503);
  } finally {
    console.error = original;
  }
});
