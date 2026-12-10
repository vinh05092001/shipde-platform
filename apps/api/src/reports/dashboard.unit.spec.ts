import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { GUARDS_METADATA } from '@nestjs/common/constants';
import { PermissionsGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { DashboardController } from './dashboard.controller';
import { DashboardService, businessWindows } from './dashboard.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
// 2026-12-03 08:00 in Ho Chi Minh City.
const NOW = new Date('2026-12-03T01:00:00Z');

test('AC-DASH-01-01 the business day is the Ho Chi Minh calendar day, ending at the clock', () => {
  const w = businessWindows(NOW);
  assert.equal(w.date, '2026-12-03');
  assert.equal(w.today.gte.toISOString(), '2026-12-02T17:00:00.000Z');
  // Review round 1: a later timestamp on the same day is after the evaluation instant.
  assert.equal(w.today.lte, NOW);
  assert.equal(w.week.gte.toISOString(), '2026-11-26T17:00:00.000Z');
  assert.equal(w.week.lte, NOW);
  assert.equal(businessWindows(new Date('2026-12-02T16:59:59.999Z')).date, '2026-12-02');
  assert.equal(businessWindows(new Date('2026-12-02T17:00:00.000Z')).date, '2026-12-03');
});

type Group = { branch_id: string | null; warehouse_id: string | null; n: number };
type Where = { merchant_id: string; created_at: { gte: Date; lte?: Date; lt?: Date } };
const DAY_MS = 24 * 3600 * 1000;

/** Week groups: the first five were created today, the last one yesterday. */
const GROUPS: Group[] = [
  { branch_id: null, warehouse_id: WH_A, n: 3 },
  { branch_id: null, warehouse_id: 'HN-01', n: 2 },
  { branch_id: null, warehouse_id: WH_B, n: 4 },
  { branch_id: null, warehouse_id: null, n: 5 },
  { branch_id: null, warehouse_id: 'UNKNOWN-WH', n: 1 },
  { branch_id: null, warehouse_id: WH_A, n: 7 },
];

/** A one-shop database: a user granted WH_A (or the system Owner), with orders in `GROUPS`. */
function fixture(
  opts: { role?: string; permissions?: string[]; session?: boolean; scopes?: string[] } = {}
) {
  const orderWheres: Where[] = [];
  const userWheres: Array<{ merchant_id?: string }> = [];
  const sessionWheres: Array<{ merchant_id?: string }> = [];
  const userRow = {
    role: opts.role ?? 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: opts.scopes ?? [WH_A],
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { merchant_id: string; OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter(
      (row) =>
        where.merchant_id === SHOP &&
        where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const inWindow = (where: Where) => {
    orderWheres.push(where);
    if (where.merchant_id !== SHOP) return [];
    const start = where.created_at.gte.getTime();
    const todayStart = businessWindows(NOW).today.gte.getTime();
    // D21: a closed earlier day (`lt`) holds the yesterday group only on yesterday.
    if (where.created_at.lt) return start === todayStart - DAY_MS ? GROUPS.slice(5) : [];
    return GROUPS.slice(0, start === todayStart ? 5 : 6);
  };
  const tx = {
    deviceSession: {
      findFirst: async ({ where }: { where: { merchant_id?: string } }) => {
        sessionWheres.push(where);
        return opts.session === false ? null : { id: 's1' };
      },
    },
    user: {
      findFirst: async ({ where }: { where: { merchant_id?: string } }) => {
        userWheres.push(where);
        return where.merchant_id === SHOP ? userRow : null;
      },
      findUnique: async ({ where }: { where: { merchant_id?: string } }) => {
        userWheres.push(where);
        return userRow;
      },
    },
    // The real RbacService resolves the system role's permissions from this row.
    role: {
      findFirst: async () => ({
        permissions: (opts.permissions ?? ['order:view']).map((code) => ({
          permission: { code },
        })),
      }),
    },
    warehouse: { findMany },
    branch: { findMany },
    order: {
      count: async ({ where }: { where: Where }) => inWindow(where).reduce((s, g) => s + g.n, 0),
      groupBy: async ({ where }: { where: Where }) =>
        inWindow(where).map(({ branch_id, warehouse_id, n }) => ({
          branch_id,
          warehouse_id,
          _count: { _all: n },
        })),
    },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const service = new DashboardService(db as never, new RbacService(db as never));
  const actor = { userId: USER, merchantId: SHOP, role: userRow.role, sessionId: 's1' };
  return { service, actor, orderWheres, userWheres, sessionWheres };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return {
      status: err.getStatus(),
      body: err.getResponse() as { error: Record<string, unknown> },
    };
  }
  assert.fail('expected a canonical error');
}

test('AC-DASH-01-01 the Owner counts every order of the shop for today and the last 7 days', async () => {
  const f = fixture({ role: 'OWNER' });
  const { view, evaluated_at } = await f.service.read(f.actor);
  assert.deepEqual(view, {
    business_date: '2026-12-03',
    time_zone: 'Asia/Ho_Chi_Minh',
    scope: 'SHOP',
    orders: { created_today: 15, created_last_7_days: 22, created_by_day: [0, 0, 0, 0, 0, 7, 15] },
    // A2 (D7): this fixture's role holds order:view only, so neither section is read.
    exceptions: null,
    returns: null,
  });
  assert.equal(evaluated_at, NOW.toISOString());
  for (const where of f.orderWheres) assert.equal(where.merchant_id, SHOP);
});

test('AC-DASH-01-02 a warehouse grant counts only orders the order read rule lets it see', async () => {
  const f = fixture();
  const { view } = await f.service.read(f.actor);
  // WH_A by id (3) and by its code HN-01 (2); WH_B, no origin and an unknown code are not counted.
  assert.equal(view.scope, 'GRANTED');
  assert.deepEqual(view.orders, {
    created_today: 5,
    created_last_7_days: 12,
    created_by_day: [0, 0, 0, 0, 0, 7, 5],
  });
  for (const where of f.orderWheres) assert.equal(where.merchant_id, SHOP);
  // Review round 1: every user read, including the permission re-read, is pinned to the shop.
  assert.ok(f.userWheres.length >= 2);
  for (const where of f.userWheres) assert.equal(where.merchant_id, SHOP);
});

test('AC-DASH-01-02 a wildcard grant counts exactly what a single order read would allow', async () => {
  const f = fixture({ scopes: ['*'] });
  const { view } = await f.service.read(f.actor);
  // D5 parity with getOrder: '*' grants every stored warehouse reference, resolved or not; only
  // the order with no origin at all stays tenant-wide only.
  assert.equal(view.scope, 'GRANTED');
  assert.deepEqual(view.orders, {
    created_today: 10,
    created_last_7_days: 17,
    created_by_day: [0, 0, 0, 0, 0, 7, 10],
  });
});

test('AC-DASH-01-03 no order:view is refused before any order is read', async () => {
  const f = fixture({ permissions: ['shipment:track_exceptions'] });
  const { status, body } = await failure(f.service.read(f.actor));
  assert.equal(status, 403);
  assert.equal(body.error.code, 'FORBIDDEN');
  assert.equal(f.orderWheres.length, 0);
});

test('AC-DASH-01-03 a session that ended after the guard is 401 SESSION_INVALID with LOGIN', async () => {
  const f = fixture({ session: false });
  const { status, body } = await failure(f.service.read(f.actor));
  assert.equal(status, 401);
  assert.equal(body.error.code, 'SESSION_INVALID');
  assert.equal(body.error.next_action, 'LOGIN');
  assert.equal(f.orderWheres.length, 0);
});

/** Runs the controller on a request as SessionGuard leaves it; returns the status and body. */
async function http(f: ReturnType<typeof fixture>, req: Record<string, unknown>) {
  const sent: { status?: number; body?: string } = {};
  const res = {
    status: (code: number) => ((sent.status = code), res),
    setHeader: () => res,
    end: (body: string) => void (sent.body = body),
  };
  await new DashboardController(f.service).read(req as never, res as never);
  return sent;
}

test('D5 review round 2: the route reads the user and session only inside the session shop', async () => {
  // The shared PermissionsGuard reads the user and device session by id with no shop predicate.
  const guards = Reflect.getMetadata(GUARDS_METADATA, DashboardController) as unknown[];
  assert.ok(!guards.includes(PermissionsGuard), 'no unpinned PermissionsGuard pre-read');
  const f = fixture();
  const sent = await http(f, { userId: USER, merchantId: SHOP, sessionId: 's1' });
  assert.equal(sent.status, 200);
  assert.deepEqual(JSON.parse(sent.body ?? '{}').data.orders, {
    created_today: 5,
    created_last_7_days: 12,
    created_by_day: [0, 0, 0, 0, 0, 7, 5],
  });
  assert.ok(f.userWheres.length >= 2 && f.sessionWheres.length === 1);
  for (const where of [...f.userWheres, ...f.sessionWheres]) assert.equal(where.merchant_id, SHOP);
});

test('D5 review round 2: a session without a shop is 403 before any user or session read', async () => {
  const f = fixture();
  const { status, body } = await failure(
    http(f, { userId: USER, merchantId: null, sessionId: 's1' })
  );
  assert.equal(status, 403);
  assert.equal(body.error.code, 'FORBIDDEN');
  assert.equal(f.userWheres.length + f.sessionWheres.length + f.orderWheres.length, 0);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-DASH-01-03 a body on the dashboard GET is the canonical 400, before the JSON parser', () => {
  const order: string[] = [];
  let guard: Middleware | undefined;
  const app = {
    use: (...args: unknown[]) => {
      const fn = args[args.length - 1] as Middleware & { name: string };
      order.push(fn.name);
      if (fn.name === 'dashboardBodyGuard') guard = fn;
    },
    useBodyParser: () => void order.push('json'),
    set: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  assert.ok(guard, 'registered');
  assert.ok(order.indexOf('dashboardBodyGuard') < order.indexOf('json'));
  const run = (url: string, headers: Record<string, string>) => {
    const sent: { passed?: boolean; status?: number; body?: string } = {};
    const res = {
      writeHead: (status: number) => void (sent.status = status),
      end: (body: string) => void (sent.body = body),
    };
    guard!(
      { method: 'GET', url, headers, resume: () => undefined },
      res,
      () => (sent.passed = true)
    );
    return sent;
  };
  const refused = run('/API/V1/Reports/Dashboard/', { 'content-length': '2' });
  assert.equal(refused.status, 400);
  assert.match(refused.body ?? '', /"code":"VALIDATION_ERROR".*"correlation_id"/);
  assert.equal(run('/api/v1/reports/dashboard', { 'transfer-encoding': 'chunked' }).status, 400);
  assert.deepEqual(run('/api/v1/reports/dashboard', { 'content-length': '00' }), { passed: true });
  assert.deepEqual(run('/api/v1/reports/dashboard?x=1', {}), { passed: true });
  assert.deepEqual(run('/api/v1/orders', { 'content-length': '2' }), { passed: true });
});
