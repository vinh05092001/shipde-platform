import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { registerExceptionOutcomesBodyGuard } from './exception-outcomes-body-guard';
import { outcomeMetrics, safeCount, type OutcomeGroup } from './exception-outcomes-metrics';
import { SYSTEM_ROLES } from '../rbac/rbac.constants';
import {
  ceilMicros,
  formatMicros,
  parseInstant,
  type Instant,
  parseWindowQuery,
  resolveWindow,
} from './exception-outcomes-window';
import { ExceptionOutcomesService, OUTCOME_PERMISSION } from './exception-outcomes.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const NOW = new Date('2026-12-03T10:00:00Z');
const NOW_US = BigInt(NOW.getTime()) * 1000n;
const us = (iso: string) => BigInt(Date.parse(iso)) * 1000n;
const PATH = '/api/v1/reports/exception-outcomes';
/** The SQL bound a value parses to, or null. */
const parseRfc3339 = (text: string) => {
  const at = parseInstant(text);
  return at && ceilMicros(at);
};
/** A whole-microsecond requested instant. */
const at = (micros: bigint) => ({ micros, sub: '' });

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
  // Each bucket is safe, but their sum is not: resolved and cases fail closed too.
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(
    await status(() => outcomeMetrics([group('RESCUED', max, 0), group('RETURNED', 2, 0)])),
    500
  );
  assert.equal(
    await status(() => outcomeMetrics([group('RESCUED', max, 0), group('OPEN', 2, 0)])),
    500
  );
});

test('AC-EXC-05-01 the rate and time are exact integer quotients rounded down', () => {
  const m = outcomeMetrics([
    group('RESCUED', 1_999_799_999_999, 0),
    group('RETURNED', 200_000_000, 1_999_999_999_998),
  ]);
  assert.equal(m.totals.rescue_rate_bps, 9998);
  assert.equal(m.totals.avg_seconds_to_outcome, 0);
});

test('AC-EXC-05-03 the window is strict RFC 3339, closed and bounded', async () => {
  assert.equal(parseRfc3339('2026-02-30T00:00:00Z'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:60Z'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:00'), null);
  assert.equal(parseRfc3339('2026-12-01'), null);
  assert.equal(parseRfc3339('2026-12-01T10:00:00+24:00'), null);
  assert.equal(parseRfc3339('2026-12-01T17:00:00+07:00'), us('2026-12-01T10:00:00Z'));
  const ok = parseWindowQuery(`${PATH}?from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00.5Z`);
  assert.equal(formatMicros(ceilMicros(ok.to as Instant)), '2026-12-01T00:00:00.500Z');
  for (const q of ['x=1', 'from=2026-11-01T00:00:00Z&from=2026-11-02T00:00:00Z', 'to=', 'to=soon'])
    assert.equal(await status(() => parseWindowQuery(`${PATH}?${q}`)), 400, q);
  const def = resolveWindow({}, NOW_US);
  assert.equal(formatMicros(def.from), '2026-11-03T10:00:00.000Z');
  assert.equal(def.to, NOW_US);
  assert.equal(
    await status(() => resolveWindow({ from: at(NOW_US), to: at(NOW_US) }, NOW_US)),
    400
  );
  const end = us('2026-11-02T00:00:00Z');
  const long = { from: at(us('2026-08-02T00:00:00Z')), to: at(end + 1n) };
  assert.equal(await status(() => resolveWindow(long, NOW_US)), 400);
  assert.equal(resolveWindow({ ...long, to: at(end) }, NOW_US).to, end);
});

test('AC-EXC-05-03 any RFC 3339 precision and year is exact; sub-microsecond bounds round up', () => {
  const midnight = us('2026-12-01T00:00:00Z');
  // Ten fractional digits are valid RFC 3339; a case at midnight is not before 00:00:00.0005.
  assert.equal(parseRfc3339('2026-12-01T00:00:00.0000000000Z'), midnight);
  assert.equal(parseRfc3339('2026-12-01T00:00:00.0005Z'), midnight + 500n);
  assert.equal(parseRfc3339('2026-12-01T00:00:00.0000001Z'), midnight + 1n);
  assert.equal(parseRfc3339('2026-12-01T00:00:00.000001999Z'), midnight + 2n);
  assert.equal(formatMicros(midnight + 500n), '2026-12-01T00:00:00.000500Z');
  // Years 0000-0099 are not shifted to 1900-1999; Feb 29 follows the Gregorian leap rule.
  const y99 = parseRfc3339('0099-12-01T00:00:00Z') as bigint;
  assert.equal(formatMicros(y99), '0099-12-01T00:00:00.000Z');
  assert.equal(
    formatMicros(parseRfc3339('0000-02-29T00:00:00Z') as bigint),
    '0000-02-29T00:00:00.000Z'
  );
  assert.equal(parseRfc3339('1900-02-29T00:00:00Z'), null);
  assert.equal(resolveWindow({ to: at(y99) }, NOW_US).to, y99);
});

test('AC-EXC-05-03 order and width are checked on the requested instants, not rounded ones', async () => {
  const win = (from: string, to: string) =>
    resolveWindow(parseWindowQuery(`${PATH}?from=${from}&to=${to}`), NOW_US);
  // 0.8 µs long: a positive window, though both bounds round up to the same microsecond.
  const tiny = win('2026-12-01T00:00:00.0000001Z', '2026-12-01T00:00:00.0000009Z');
  assert.equal(tiny.to - tiny.from, 0n);
  for (const [from, to] of [
    ['2026-12-01T00:00:00.0000009Z', '2026-12-01T00:00:00.0000001Z'],
    ['2026-12-01T00:00:00.00000050Z', '2026-12-01T00:00:00.0000005Z'],
    // 92 days and 0.9 µs: too long, though the rounded bounds are exactly 92 days apart.
    ['2026-08-02T00:00:00.0000001Z', '2026-11-02T00:00:00.0000010Z'],
  ])
    assert.equal(await status(() => win(from, to)), 400, `${from} ${to}`);
  const exact = win('2026-08-02T00:00:00.0000001Z', '2026-11-02T00:00:00.00000010Z');
  assert.equal(exact.to - exact.from, 92n * 86_400_000_000n);
});

/** One shop: a WAREHOUSE user granted WH_A (or the Owner); the grouped read returns `groups`. */
function fixture(
  groups: OutcomeGroup[],
  opts: { owner?: boolean; perms?: string[]; scopes?: string[] } = {}
) {
  const sql: string[] = [];
  const params: unknown[][] = [];
  const userRow = {
    role: opts.owner ? 'OWNER' : 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: [],
    warehouse_scopes: opts.scopes ?? [WH_A],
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
      // Nested Prisma.sql fragments flatten into one text and one parameter list, as Prisma does.
      const query = Prisma.sql(strings, ...(values as Prisma.Sql[]));
      const text = query.sql;
      sql.push(text);
      params.push(query.values);
      return text.includes('exception_cases') ? groups : [{ now: NOW_US }];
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
  // D6: the order read rule unchanged: a '*' grant also covers an unmatched stored reference.
  const all = fixture(groups, { scopes: ['*'] });
  assert.equal((await all.service.read(all.actor, PATH)).data.totals.rescued, 25);
});

test('AC-EXC-05-04 the Finance template views exception outcomes (RBAC matrix V)', () => {
  const finance = SYSTEM_ROLES.find((r) => r.code === 'FINANCE');
  assert.ok(finance?.permissions.includes(OUTCOME_PERMISSION));
});

test('AC-EXC-05-02 the grouped read is pinned to the session shop and the default window', async () => {
  const f = fixture([]);
  const { data, evaluated_at } = await f.service.read(f.actor, PATH);
  assert.equal(evaluated_at, NOW.toISOString());
  const sub = fixture([]);
  const bounded = `${PATH}?from=2026-12-01T00:00:00.0005Z&to=2026-12-02T00:00:00Z`;
  await sub.service.read(sub.actor, bounded);
  const read = sub.params[sub.sql.findIndex((t) => t.includes('exception_cases'))];
  // [merchant, from seconds, from micros, last seconds, last micros]: no millisecond truncation;
  // the upper bound is the last microsecond counted (`<=`), one before the exclusive `to`.
  assert.deepEqual(read.slice(1, 5), [
    Date.parse('2026-12-01T00:00:00Z') / 1000,
    500,
    Date.parse('2026-12-02T00:00:00Z') / 1000 - 1,
    999_999,
  ]);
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

test('AC-EXC-05-04 scope is applied in the grouped read, before the group limit', async () => {
  const grouped = (f: ReturnType<typeof fixture>) => {
    const i = f.sql.findIndex((t) => t.includes('exception_cases'));
    return { text: f.sql[i], values: f.params[i] };
  };
  // A reader granted WH_A: the grant reaches the query that counts and limits the groups.
  const f = fixture([]);
  await f.service.read(f.actor, PATH);
  const scoped = grouped(f);
  assert.ok(scoped.text.indexOf('ANY(') < scoped.text.lastIndexOf('LIMIT'), scoped.text);
  assert.match(scoped.text, /FROM warehouses r WHERE r\.merchant_id = \?::uuid AND r\.id::text = /);
  assert.match(scoped.text, /exception_cases\.branch_id IS NULL\s/);
  assert.ok(scoped.values.some((v) => Array.isArray(v) && v.length === 1 && v[0] === WH_A));
  // No grant at all: only cases naming no warehouse could pass, and none names neither.
  const none = fixture([], { scopes: [] });
  await none.service.read(none.actor, PATH);
  assert.doesNotMatch(grouped(none).text, /ANY\(/);
  assert.match(grouped(none).text, /exception_cases\.warehouse_id IS NULL/);
  // The unscoped Owner reads every case of the shop.
  const owner = fixture([], { owner: true });
  await owner.service.read(owner.actor, PATH);
  assert.doesNotMatch(grouped(owner).text, /ANY\(|IS NULL/);
});

test('AC-EXC-05-03 RFC 3339 allows lowercase t and z (review round 4)', () => {
  const win = (q: string) => resolveWindow(parseWindowQuery(`${PATH}?${q}`), NOW_US);
  const lower = win('from=2026-11-01t00:00:00z&to=2026-12-01t07:00:00%2B07:00');
  const upper = win('from=2026-11-01T00:00:00Z&to=2026-12-01T00:00:00Z');
  assert.equal(lower.from, upper.from);
  assert.equal(lower.to, upper.to);
});

test('AC-EXC-05-03 the year range is checked on the requested instants, before rounding', async () => {
  const win = (q: string) => resolveWindow(parseWindowQuery(`${PATH}?${q}`), NOW_US);
  const END = BigInt(Date.UTC(10000, 0, 1)) * 1000n;
  // 0.9999999 s before 10000-01-01: inside year 9999, though its rounded bound is 10000-01-01.
  const last = win('from=9999-12-31T23:59:59Z&to=9999-12-31T23:59:59.9999999Z');
  assert.equal(last.to, END);
  assert.equal(last.last, END - 1n);
  assert.deepEqual(last.window, {
    from: '9999-12-31T23:59:59.000Z',
    to: '9999-12-31T23:59:59.9999999Z',
  });
  // Instants that are themselves outside 0000-9999 UTC stay refused.
  for (const q of [
    'from=9999-12-31T23:00:00Z&to=9999-12-31T23:30:00-01:00',
    'from=0000-01-01T00:00:00+00:01&to=0000-01-02T00:00:00Z',
  ])
    assert.equal(await status(() => win(q)), 400, q);
  // Whole-microsecond windows read as before: `to` exclusive, `last` one microsecond earlier.
  const plain = win('from=2026-12-01T00:00:00Z&to=2026-12-02T00:00:00.5Z');
  assert.equal(plain.last, us('2026-12-02T00:00:00.5Z') - 1n);
  assert.deepEqual(plain.window, {
    from: '2026-12-01T00:00:00.000Z',
    to: '2026-12-02T00:00:00.500Z',
  });
});
