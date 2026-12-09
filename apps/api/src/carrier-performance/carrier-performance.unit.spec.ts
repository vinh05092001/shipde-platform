import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { CarrierPerformanceService } from './carrier-performance.service';
import { bps, performanceRows, type PerformanceGroup } from './carrier-performance-view';
import { reportWindow } from './carrier-performance-window';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const WH_B = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
// 2026-12-02 22:30 in Vietnam is still 2026-12-02 15:30 UTC.
const NOW = new Date('2026-12-02T15:30:00Z');

function group(
  carrier_code: string,
  status: string,
  n: number,
  extra: Partial<PerformanceGroup> = {}
) {
  return {
    carrier_code,
    status,
    shipments: n,
    with_exception: 0,
    charged_shipments: 0,
    negative_fees: 0,
    charged_total: 0n,
    quoted_of_charged: 0n,
    ...extra,
  };
}

async function failure(run: () => unknown) {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; retryable: boolean; fields?: { field: string; code: string }[] };
    };
    return { status: err.getStatus(), ...body.error };
  }
  return { status: 200, code: 'OK', retryable: false, fields: undefined };
}

test('AC-DASH-02-01 outcomes, success, return and exception rates and cost per carrier', () => {
  const rows = performanceRows([
    group('JT', 'IN_TRANSIT', 1),
    group('GHN', 'DELIVERED', 6, {
      with_exception: 1,
      charged_shipments: 6,
      charged_total: 200_000n,
      quoted_of_charged: 210_000n,
    }),
    group('GHN', 'RETURNED', 1, { with_exception: 1 }),
    group('GHN', 'RETURNING', 1),
    group('GHN', 'LOST', 1),
    group('GHN', 'CANCELLED', 2),
    group('GHN', 'PICKING', 1),
  ]);
  assert.deepEqual(
    rows.map((r) => r.carrier_code),
    ['GHN', 'JT']
  );
  const ghn = rows[0];
  assert.equal(ghn.shipments, 12);
  assert.deepEqual(ghn.outcomes, {
    in_progress: 1,
    delivered: 6,
    returned: 2,
    cancelled: 2,
    lost_or_damaged: 1,
  });
  assert.equal(ghn.settled, 9);
  assert.equal(ghn.delivery_success_bps, 6667);
  assert.equal(ghn.return_bps, 2222);
  assert.equal(ghn.with_exception, 2);
  assert.equal(ghn.exception_bps, 1667);
  assert.deepEqual(ghn.cost, {
    charged_shipments: 6,
    charged_fee_total: 200_000,
    average_charged_fee: 33_333,
    quoted_fee_of_charged: 210_000,
    fee_variance_total: -10_000,
  });
  // Nothing settled and nothing charged: rates and the average are null, never 0 or NaN.
  assert.equal(rows[1].delivery_success_bps, null);
  assert.equal(rows[1].return_bps, null);
  assert.equal(rows[1].cost.average_charged_fee, null);
  assert.equal(bps(1, 2), 5000);
  assert.equal(bps(1, 3), 3333);
  assert.equal(bps(2, 3), 6667);
});

test('AC-DASH-02-04 a negative or unsafe fee and an unknown status fail closed', async () => {
  const unsafe = BigInt(Number.MAX_SAFE_INTEGER) + 1n;
  for (const bad of [
    group('GHN', 'DELIVERED', 1, { negative_fees: 1 }),
    group('GHN', 'DELIVERED', 1, { charged_shipments: 1, charged_total: unsafe }),
    group('GHN', 'DRAFT', 1),
    group('NINJA', 'DELIVERED', 1),
  ]) {
    const err = await failure(() => performanceRows([bad]));
    assert.equal(err.status, 500);
    assert.equal(err.retryable, false);
  }
});

test('AC-DASH-02-02 the window defaults to the 30 Vietnam days ending today', () => {
  const w = reportWindow({}, NOW);
  assert.equal(w.to, '2026-12-02');
  assert.equal(w.from, '2026-11-03');
  assert.equal(w.start.toISOString(), '2026-11-02T17:00:00.000Z');
  assert.equal(w.end.toISOString(), '2026-12-02T17:00:00.000Z');
  // 00:30 on 3 December in Vietnam is already the next business day.
  assert.equal(reportWindow({}, new Date('2026-12-02T17:30:00Z')).to, '2026-12-03');
  const one = reportWindow({ from: '2026-02-28', to: '2026-02-28' }, NOW);
  assert.equal(one.start.toISOString(), '2026-02-27T17:00:00.000Z');
  assert.equal(one.end.toISOString(), '2026-02-28T17:00:00.000Z');
  assert.equal(reportWindow({ to: '2026-10-31' }, NOW).from, '2026-10-02');
  assert.equal(reportWindow({ from: '2026-11-30' }, NOW).to, '2026-12-02');
  assert.equal(reportWindow({ from: '2026-09-02', to: '2026-12-02' }, NOW).from, '2026-09-02');
});

test('AC-DASH-02-02 dates before 1970-01-01 are refused; a default window is clamped', () => {
  // The default window near the floor starts on 1970-01-01 and replays unchanged (D3, D9).
  const fallback = reportWindow({ to: '1970-01-10' }, NOW);
  assert.equal(fallback.from, '1970-01-01');
  assert.equal(fallback.start.toISOString(), '1969-12-31T17:00:00.000Z');
  const replay = reportWindow({ from: fallback.from, to: fallback.to }, NOW);
  assert.equal(replay.from, '1970-01-01');
  assert.equal(replay.to, '1970-01-10');
  assert.equal(replay.end.toISOString(), '1970-01-10T17:00:00.000Z');
  assert.equal(reportWindow({ to: '1970-01-30' }, NOW).from, '1970-01-01');
  assert.equal(reportWindow({ to: '1970-01-31' }, NOW).from, '1970-01-02');
});

test('AC-DASH-02-02 invalid, repeated, unknown, reversed, long and future windows are 400', async () => {
  const cases: [unknown, string, string][] = [
    [{ from: '2026-02-30' }, 'from', 'INVALID_DATE'],
    [{ to: '2026-1-01' }, 'to', 'INVALID_DATE'],
    [{ from: ['2026-11-01', '2026-11-02'] }, 'from', 'INVALID_DATE'],
    [{ from: { a: '1' } }, 'from', 'INVALID_DATE'],
    [{ page: '1' }, 'query', 'UNKNOWN_PARAMETER'],
    [{ from: '2026-11-02', to: '2026-11-01' }, 'from', 'AFTER_TO'],
    [{ from: '2026-08-31', to: '2026-12-01' }, 'to', 'RANGE_TOO_LONG'],
    [{ from: '2026-12-03', to: '2026-12-04' }, 'from', 'IN_FUTURE'],
    [{ from: '1969-12-31', to: '1970-01-05' }, 'from', 'OUT_OF_RANGE'],
    [{ to: '0100-01-01' }, 'to', 'OUT_OF_RANGE'],
    [{ from: '0099-12-03', to: '1970-01-01' }, 'from', 'OUT_OF_RANGE'],
  ];
  // Year 0000 is a calendar date but outside the supported range: both fields are named.
  const zero = await failure(() => reportWindow({ from: '0000-02-29', to: '0000-02-29' }, NOW));
  assert.deepEqual(
    zero.fields?.map((f) => [f.field, f.code]),
    [
      ['from', 'OUT_OF_RANGE'],
      ['to', 'OUT_OF_RANGE'],
    ]
  );
  for (const [query, field, code] of cases) {
    const err = await failure(() => reportWindow(query, NOW));
    assert.equal(err.status, 400, JSON.stringify(query));
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.deepEqual(
      err.fields?.map((f) => [f.field, f.code]),
      [[field, code]]
    );
  }
});

/** A one-shop database: a user granted WH_A, with groups stored at WH_A (id and code), WH_B and none. */
function fixture(role: string, permissions = ['shipment:track_exceptions'], enabled = true) {
  const raw: string[] = [];
  const userWheres: unknown[] = [];
  const userRow = {
    role,
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) => {
    userWheres.push(where);
    return where.merchant_id === SHOP ? userRow : null;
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
  const at = (warehouse_id: string | null, status: string, n: number) => ({
    ...group('GHN', status, n),
    branch_id: null,
    warehouse_id,
    charged_total: '0',
    quoted_of_charged: '0',
  });
  const tx = {
    productCapability: {
      findUnique: async () => ({ default_enabled: true, assignments: [{ enabled, version: 1 }] }),
    },
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: { findMany },
    branch: { findMany },
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      raw.push(strings.join('?'));
      if (strings[0].includes('now()')) return [{ now: NOW }];
      assert.equal(values[0], SHOP);
      return [
        at(WH_A, 'DELIVERED', 2),
        at('HN-01', 'RETURNED', 1),
        at(WH_B, 'DELIVERED', 4),
        at(null, 'DELIVERED', 8),
      ];
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new CarrierPerformanceService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role, sessionId: 's1' };
  return { service, actor, raw, userWheres, policy: tx.productCapability };
}

test('AC-DASH-02-03 a warehouse grant counts only its own shipments, by id or row code', async () => {
  const f = fixture('WAREHOUSE');
  const { view, evaluated_at } = await f.service.read(f.actor, {});
  assert.equal(evaluated_at, NOW.toISOString());
  assert.equal(view.scope, 'GRANTED');
  assert.equal(view.carriers[0].shipments, 3);
  assert.equal(view.carriers[0].outcomes.delivered, 2);
  assert.equal(view.carriers[0].outcomes.returned, 1);
  for (const where of f.userWheres)
    assert.equal((where as { merchant_id?: string }).merchant_id, SHOP);
  const owner = fixture('OWNER');
  const all = await owner.service.read(owner.actor, {});
  assert.equal(all.view.scope, 'SHOP');
  assert.equal(all.view.carriers[0].shipments, 15);
  // Drafts are never read and every shipment is pinned to the session shop.
  assert.match(owner.raw[1], /s\.merchant_id = \?::uuid/);
  assert.match(owner.raw[1], /<> 'DRAFT'/);
});

test('AC-DASH-02-05 a caller without the permission is refused before the parameters', async () => {
  const f = fixture('ACCOUNTANT', ['order:view']);
  const err = await failure(() => f.service.read(f.actor, { from: 'bad', page: '1' }));
  assert.equal(err.status, 403);
  assert.equal(err.code, 'FORBIDDEN');
  assert.equal(f.raw.length, 0);
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('AC-DASH-02-05 a body on the report GET is refused; a zero length is not a body', () => {
  const chain: unknown[][] = [];
  applyBodyParsers(
    {
      use: (...a: unknown[]) => chain.push(a),
      set: () => undefined,
      useBodyParser: () => 0,
    } as never,
    1
  );
  const guard = chain.find((a) => (a[0] as Middleware).name === 'performanceBodyGuard');
  assert.ok(guard, 'registered in the production parser order');
  const run = (headers: Record<string, string>, path = '/api/v1/reports/carrier-performance') => {
    let outcome: number | 'next' = 0;
    const req = { method: 'GET', url: `${path}?from=2026-12-01`, headers, resume() {} };
    const res = { writeHead: (s: number) => void (outcome = s), end: () => undefined };
    (guard[0] as Middleware)(req, res, () => void (outcome = 'next'));
    return outcome;
  };
  assert.equal(run({}), 'next');
  assert.equal(run({ 'content-length': '00' }), 'next');
  assert.equal(run({ 'content-length': '2' }), 400);
  assert.equal(run({ 'content-length': '-0' }), 400);
  assert.equal(run({ 'transfer-encoding': 'chunked' }), 400);
  assert.equal(run({ 'content-length': '2' }, '/API/v1/reports/carrier-performance/'), 400);
  assert.equal(run({ 'content-length': '2' }, '/api/v1/reports/other'), 'next');
});

test('AC3 committed denial precedes report parameters and shipment reads', async () => {
  const f = fixture('WAREHOUSE', ['shipment:track_exceptions'], false);
  assert.equal((await failure(() => f.service.read(f.actor, { from: 'bad' }))).status, 403);
  assert.equal(f.raw.length, 0);
});

test('an unavailable capability store returns 503 before report data', async () => {
  const f = fixture('OWNER');
  f.policy.findUnique = async () => {
    throw new Error('store unavailable');
  };
  const result = await failure(() => f.service.read(f.actor, {}));
  assert.equal(result.status, 503);
  assert.equal(f.raw.length, 0);
});
