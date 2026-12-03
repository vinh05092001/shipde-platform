import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerExceptionOutcomesBodyGuard } from './exception-outcomes-body-guard';
import { outcomeMetrics, safeCount, type OutcomeGroup } from './exception-outcomes-metrics';
import { parseRfc3339, parseWindowQuery, resolveWindow } from './exception-outcomes-window';
import { ExceptionOutcomesService } from './exception-outcomes.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const NOW = new Date('2026-12-03T10:00:00Z');
const PATH = '/api/v1/reports/exception-outcomes';

function group(
  status: string,
  cases: number,
  seconds: number,
  type = 'DELIVERY_FAIL',
  warehouse_id: string | null = WH_A
): OutcomeGroup {
  return {
    branch_id: null,
    warehouse_id,
    exception_type: type,
    status,
    cases: BigInt(cases),
    seconds: BigInt(seconds),
  };
}

async function status(run: Promise<unknown> | (() => unknown)) {
  try {
    await (typeof run === 'function' ? run() : run);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-EXC-05-01 outcomes fold into rescue rate, time to outcome and prevented returns', () => {
  const m = outcomeMetrics([
    group('RESCUED', 3, 3 * 3600),
    group('RETURNED', 1, 7200),
    group('RETURNING', 1, 0),
    group('WAITING_CUSTOMER', 4, 999_999),
    group('RESCUED', 2, 600, 'PICKUP_DELAY'),
    group('UNRESOLVED', 1, 1, 'PICKUP_DELAY'),
  ]);
  assert.deepEqual(m.totals, {
    cases: 12,
    open: 4,
    rescued: 5,
    returned: 2,
    unresolved: 1,
    resolved: 8,
    rescue_rate_bps: 6250,
    avg_seconds_to_outcome: Math.floor((10800 + 7200 + 600 + 1) / 8),
    prevented_returns: 3,
  });
  assert.deepEqual(
    m.by_type.map((r) => [r.exception_type, r.cases, r.rescue_rate_bps]),
    [
      ['PICKUP_DELAY', 3, 6666],
      ['STUCK_IN_TRANSIT', 0, null],
      ['DELIVERY_FAIL', 9, 6000],
      ['STATUS_MISMATCH', 0, null],
    ]
  );
  assert.equal(m.by_type[1].avg_seconds_to_outcome, null);
});

test('AC-EXC-05-05 unknown statuses or counts outside the safe range fail closed with 500', async () => {
  assert.equal(await status(() => outcomeMetrics([group('LOST_IN_SPACE', 1, 0)])), 500);
  assert.equal(await status(() => outcomeMetrics([group('RESCUED', 1, 0, 'OTHER')])), 500);
  assert.equal(await status(() => safeCount(-1n)), 500);
  assert.equal(await status(() => safeCount(BigInt(Number.MAX_SAFE_INTEGER) + 1n)), 500);
  assert.equal(safeCount(BigInt(Number.MAX_SAFE_INTEGER)), Number.MAX_SAFE_INTEGER);
});

test('AC-EXC-05-03 the window is strict RFC 3339, closed and bounded', async () => {
  assert.equal(parseRfc3339('2026-02-30T00:00:00Z'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:60Z'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:00'), null);
  assert.equal(parseRfc3339('2026-12-01'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:00+24:00'), null);
  assert.equal(
    parseRfc3339('2026-12-01T17:00:00+07:00')?.toISOString(),
    '2026-12-01T10:00:00.000Z'
  );
  const ok = parseWindowQuery(`${PATH}?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00.5Z`);
  assert.equal(ok.to?.toISOString(), '2026-12-01T00:00:00.500Z');
  for (const q of ['x=1', 'from=2026-11-01T00:00:00Z&from=2026-11-02T00:00:00Z', 'to=', 'to=soon'])
    assert.equal(await status(() => parseWindowQuery(`${PATH}?${q}`)), 400, q);
  const def = resolveWindow({}, NOW);
  assert.equal(def.from.toISOString(), '2026-11-03T10:00:00.000Z');
  assert.equal(def.to.toISOString(), NOW.toISOString());
  assert.equal(await status(() => resolveWindow({ from: NOW, to: NOW }, NOW)), 400);
  const long = { from: new Date('2026-08-01T00:00:00Z'), to: new Date('2026-11-02T00:00:01Z') };
  assert.equal(await status(() => resolveWindow(long, NOW)), 400);
});

/** One shop: a WAREHOUSE user granted WH_A (or the Owner); the grouped read returns `groups`. */
function fixture(groups: OutcomeGroup[], opts: { owner?: boolean; perms?: string[] } = {}) {
  const sql: string[] = [];
  const params: unknown[][] = [];
  const userRow = {
    role: opts.owner ? 'OWNER' : 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: [],
    warehouse_scopes: [WH_A],
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter((row) =>
      where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: {
      findFirst: async ({ where }: { where: { merchant_id?: string } }) =>
        where.merchant_id === SHOP ? userRow : null,
    },
    warehouse: { findMany },
    branch: { findMany: async () => [] },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const text = strings.join('?');
      sql.push(text);
      params.push(values);
      return text.includes('exception_cases') ? groups : [{ now: NOW }];
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => opts.perms ?? ['shipment:track_exceptions'] };
  const service = new ExceptionOutcomesService(db as never, rbac as never);
  const role = opts.owner ? 'OWNER' : 'WAREHOUSE';
  const actor = { userId: USER, merchantId: SHOP, role, sessionId: 's1' };
  return { service, actor, sql, params };
}

test('AC-EXC-05-04 a warehouse grant counts only its own cases, by id or by row code', async () => {
  const groups = [
    group('RESCUED', 2, 100),
    group('RESCUED', 5, 100, 'DELIVERY_FAIL', 'HN-01'),
    group('RESCUED', 7, 100, 'DELIVERY_FAIL', WH_B),
    group('RESCUED', 11, 100, 'DELIVERY_FAIL', 'UNKNOWN-WH'),
    group('RESCUED', 13, 100, 'DELIVERY_FAIL', null),
  ];
  const f = fixture(groups);
  const { data } = await f.service.read(f.actor, PATH);
  assert.equal(data.totals.rescued, 7);
  const owner = fixture(groups, { owner: true });
  assert.equal((await owner.service.read(owner.actor, PATH)).data.totals.rescued, 38);
});

test('AC-EXC-05-02 the grouped read is pinned to the session shop and the default window', async () => {
  const f = fixture([]);
  const { data, evaluated_at } = await f.service.read(f.actor, PATH);
  assert.equal(evaluated_at, NOW.toISOString());
  assert.deepEqual(data.window, { from: '2026-11-03T10:00:00.000Z', to: NOW.toISOString() });
  assert.equal(data.totals.cases, 0);
  const at = f.sql.findIndex((s) => s.includes('exception_cases'));
  assert.match(f.sql[at], /merchant_id = \?::uuid/);
  assert.equal(f.params[at][0], SHOP);
});

test('AC-EXC-05-05 no permission is 403 before the query string is read', async () => {
  const f = fixture([], { perms: ['order:view'] });
  assert.equal(await status(f.service.read(f.actor, `${PATH}?bogus=1`)), 403);
  assert.equal(f.sql.length, 0);
});

test('AC-EXC-05-05 a GET body is refused; a decimal zero length is no body', () => {
  const passes = (headers: Record<string, string>, url = PATH) => {
    let passed = false;
    const app = {
      use: (fn: (req: unknown, res: unknown, next: () => void) => void) =>
        fn(
          { method: 'GET', url, headers, resume: () => undefined },
          { writeHead: () => undefined, end: () => undefined },
          () => (passed = true)
        ),
    };
    registerExceptionOutcomesBodyGuard(app);
    return passed;
  };
  assert.equal(passes({}), true);
  assert.equal(passes({ 'content-length': '00' }), true);
  assert.equal(passes({ 'content-length': '1' }), false);
  assert.equal(passes({ 'transfer-encoding': 'chunked' }, `${PATH}/?to=x`), false);
  assert.equal(passes({ 'content-length': '1' }, '/api/v1/orders'), true);
});
