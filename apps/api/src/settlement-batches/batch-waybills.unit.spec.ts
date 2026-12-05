import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { listInput } from './batch-input';
import { lineTotals, toWaybill, type LineRow } from './batch-waybills';
import { BatchWaybillsService } from './batch-waybills.service';

const PERIOD = '11111111-1111-4111-8111-111111111111';
const BATCH = '22222222-2222-4222-8222-222222222222';
const ACCOUNT = '33333333-3333-4333-8333-333333333333';
const OTHER_ACCOUNT = '44444444-4444-4444-8444-444444444444';
const actor = { userId: 'u-1', merchantId: 'm-1', sessionId: 's-1' } as PeriodActor;
const MAX = BigInt(Number.MAX_SAFE_INTEGER);

const line = (row: number, cod: bigint, fee: bigint): LineRow => ({
  id: `00000000-0000-4000-8000-${String(row).padStart(12, '0')}`,
  row_number: row,
  waybill: `GHN${row}`,
  cod_vnd: cod,
  fee_total_vnd: fee,
});

interface Options {
  scopes?: string[];
  warehouses?: string[];
  permissions?: string[];
  lines?: LineRow[];
  reported?: bigint;
  statedCount?: number | null;
}

/**
 * One period of ACCOUNT (no warehouse) holding BATCH, behind the service's Prisma calls. Only the
 * carrier-account filter `accountScope` builds is modelled, as in the FEAT-BAT-02 grants spec.
 */
function harness(o: Options = {}) {
  const lines = o.lines ?? [];
  const reads: string[] = [];
  const pages: unknown[] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 3_600_000),
        last_active_at: new Date(),
      }),
    },
    user: {
      findUnique: async () => ({ status: 'active', merchant_id: actor.merchantId }),
      findFirst: async () => ({
        role: 'ACCOUNTANT',
        custom_role_id: null,
        store_scopes: ['*'],
        carrier_account_scopes: o.scopes ?? ['*'],
        warehouse_scopes: o.warehouses ?? ['*'],
      }),
    },
    auditPeriod: {
      findFirst: async ({ where }: any) => {
        const scope = where.carrier_account?.is;
        assert.ok(scope, 'the period read must carry the grant filter');
        const ids: string[] | undefined = scope.id?.in;
        const inScope = (!ids || ids.includes(ACCOUNT)) && !scope.warehouse && !scope.warehouse_id;
        return where.id === PERIOD && where.merchant_id === actor.merchantId && inScope
          ? { id: PERIOD }
          : null;
      },
    },
    settlementBatch: {
      findFirst: async ({ where }: any) =>
        where.id === BATCH && where.period_id === PERIOD && where.merchant_id === actor.merchantId
          ? {
              id: BATCH,
              carrier_reported_amount_vnd: o.reported ?? 0n,
              carrier_reported_waybill_count: o.statedCount ?? null,
            }
          : null,
    },
    settlementLine: {
      aggregate: async (args: any) => {
        reads.push('aggregate');
        assert.equal(args.skip, undefined, 'totals cover every line');
        assert.equal(args.take, undefined, 'totals cover every line');
        assert.equal(args.where.merchant_id, actor.merchantId);
        const sum = (k: 'cod_vnd' | 'fee_total_vnd') =>
          lines.length ? lines.reduce((acc, l) => acc + l[k], 0n) : null;
        return {
          _count: { _all: lines.length },
          _sum: { cod_vnd: sum('cod_vnd'), fee_total_vnd: sum('fee_total_vnd') },
        };
      },
      findMany: async (args: any) => {
        reads.push('lines');
        pages.push(args);
        assert.equal(args.where.merchant_id, actor.merchantId);
        const sorted = [...lines].sort((a, b) => a.row_number - b.row_number);
        return sorted.slice(args.skip, args.skip + args.take);
      },
    },
  };
  const db = { $transaction: (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = {
    getActorPermissions: async () => o.permissions ?? ['reconciliation:run_review_audit'],
  };
  return { service: new BatchWaybillsService(db as never, rbac as never), reads, pages };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
    return 'ok';
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return `${err.getStatus()} ${err.code}`;
  }
}

test('AC-BAT-01-11 lines come paged in statement-row order with COD, fee and net per line', async () => {
  const lines = [line(3, 500n, 700n), line(1, 1000n, 100n), line(2, 2000n, 0n)];
  const h = harness({ lines, reported: 2600n });
  const first = await h.service.list(actor, PERIOD, BATCH, { page: 1, page_size: 2 });
  assert.deepEqual(
    first.data.map((l) => [l.row_number, l.waybill, l.cod_vnd, l.fee_total_vnd, l.net_vnd]),
    [
      [1, 'GHN1', 1000, 100, 900],
      [2, 'GHN2', 2000, 0, 2000],
    ]
  );
  const second = await h.service.list(actor, PERIOD, BATCH, { page: 2, page_size: 2 });
  // A fee above the COD is a negative net, never clamped.
  assert.deepEqual(
    second.data.map((l) => l.net_vnd),
    [-200]
  );
  assert.deepEqual(
    h.pages.map((p: any) => p.orderBy),
    [
      [{ row_number: 'asc' }, { id: 'asc' }],
      [{ row_number: 'asc' }, { id: 'asc' }],
    ]
  );
  for (const bad of [{ page: '0' }, { page_size: '201' }, { page: 'x' }]) {
    assert.equal(await outcome(async () => listInput(bad)), '400 VALIDATION_ERROR');
  }
});

test('AC-BAT-01-12 totals cover the whole batch on every page and flag the control amount', async () => {
  const lines = [line(1, 1000n, 100n), line(2, 2000n, 0n), line(3, 500n, 700n)];
  for (const page of [1, 2, 3]) {
    const matched = await harness({ lines, reported: 2700n }).service.list(actor, PERIOD, BATCH, {
      page,
      page_size: 1,
    });
    assert.deepEqual(matched.totals, {
      line_count: 3,
      cod_vnd: 3500,
      fee_total_vnd: 800,
      net_vnd: 2700,
      carrier_reported_amount_vnd: 2700,
      difference_vnd: 0,
      control_status: 'MATCHED',
      carrier_reported_waybill_count: null,
      waybill_count_status: 'NOT_STATED',
    });
  }
  const short = await harness({ lines, reported: 3000n }).service.list(actor, PERIOD, BATCH, {
    page: 1,
    page_size: 50,
  });
  assert.equal(short.totals.control_status, 'MISMATCH');
  assert.equal(short.totals.difference_vnd, -300);
  assert.equal(
    lineTotals({ count: 3, cod: 3500n, fee: 800n }, { reported: 2000n, statedCount: null })
      .difference_vnd,
    700
  );
  const empty = await harness({ reported: 0n }).service.list(actor, PERIOD, BATCH, {
    page: 1,
    page_size: 50,
  });
  // No line is NO_LINES even when the control amount is 0, never MATCHED.
  assert.deepEqual(empty.data, []);
  assert.equal(empty.totals.control_status, 'NO_LINES');
  assert.deepEqual(
    [empty.totals.line_count, empty.totals.cod_vnd, empty.totals.fee_total_vnd],
    [0, 0, 0]
  );
});

test('AC-BAT-01-13 out-of-grant, foreign or wrong-period ids are the same 404 and no line is read', async () => {
  const lines = [line(1, 1000n, 0n)];
  const cases: [string, Options, string, string][] = [
    ['another carrier account', { scopes: [OTHER_ACCOUNT] }, PERIOD, BATCH],
    ['a warehouse the account is not in', { warehouses: ['WH-1'] }, PERIOD, BATCH],
    ['no grants at all', { scopes: [], warehouses: [] }, PERIOD, BATCH],
    ['unknown or foreign period', {}, OTHER_ACCOUNT, BATCH],
    ['batch of another period or shop', {}, PERIOD, OTHER_ACCOUNT],
  ];
  for (const [label, opts, period, batch] of cases) {
    const h = harness({ ...opts, lines, reported: 1000n });
    const run = () => h.service.list(actor, period, batch, { page: 1, page_size: 50 });
    assert.equal(await outcome(run), '404 NOT_FOUND', label);
    assert.deepEqual(h.reads, [], label);
  }
  const noGrant = harness({ lines, permissions: ['reconciliation:import_settlement_bank'] });
  const run = () => noGrant.service.list(actor, PERIOD, BATCH, { page: 1, page_size: 50 });
  assert.equal(await outcome(run), '403 FORBIDDEN');
  assert.deepEqual(noGrant.reads, []);
  // Control: inside the grants the same read succeeds.
  for (const scopes of [[ACCOUNT], ['*']]) {
    const ok = harness({ scopes, lines, reported: 1000n });
    const res = await ok.service.list(actor, PERIOD, BATCH, { page: 1, page_size: 50 });
    assert.equal(res.totals.control_status, 'MATCHED', scopes.join());
  }
});

test('AC-BAT-01-14 an amount outside the exact JSON integer range fails closed as 500', async () => {
  const fail = async (run: () => unknown) =>
    outcome(async () => {
      run();
    });
  assert.equal(await fail(() => toWaybill(line(1, MAX + 1n, 0n))), '500 INTERNAL_ERROR');
  assert.equal(await fail(() => toWaybill(line(1, 0n, -1n))), '500 INTERNAL_ERROR');
  assert.equal(
    await fail(() =>
      lineTotals({ count: 2, cod: MAX + 1n, fee: 0n }, { reported: 0n, statedCount: null })
    ),
    '500 INTERNAL_ERROR'
  );
  assert.equal(
    await fail(() =>
      lineTotals({ count: 1, cod: 0n, fee: MAX }, { reported: MAX, statedCount: null })
    ),
    '500 INTERNAL_ERROR'
  );
  // The extremes that fit still leave exactly.
  assert.equal(
    lineTotals({ count: 1, cod: 0n, fee: MAX }, { reported: 0n, statedCount: null }).net_vnd,
    -Number(MAX)
  );
  const h = harness({ lines: [line(1, MAX, 0n), line(2, 1n, 0n)], reported: 0n });
  const run = () => h.service.list(actor, PERIOD, BATCH, { page: 1, page_size: 50 });
  assert.equal(await outcome(run), '500 INTERNAL_ERROR');
});

test('AC-BAT-01-15 the stated waybill count is compared with the member line count', async () => {
  const lines = [line(1, 1000n, 0n), line(2, 2000n, 0n)];
  const read = (statedCount: number | null, rows = lines) =>
    harness({ lines: rows, reported: 3000n, statedCount }).service.list(actor, PERIOD, BATCH, {
      page: 1,
      page_size: 1,
    });
  const matched = (await read(2)).totals;
  assert.deepEqual(
    [matched.carrier_reported_waybill_count, matched.waybill_count_status, matched.control_status],
    [2, 'MATCHED', 'MATCHED']
  );
  // The amount can match while the count does not: the two checks are independent.
  const short = (await read(3)).totals;
  assert.deepEqual([short.waybill_count_status, short.control_status], ['MISMATCH', 'MATCHED']);
  // A stated 0 against no line is a match; not stated is never guessed as 0.
  assert.equal((await read(0, [])).totals.waybill_count_status, 'MATCHED');
  assert.equal((await read(null, [])).totals.waybill_count_status, 'NOT_STATED');
  assert.equal((await read(null)).totals.carrier_reported_waybill_count, null);
});
