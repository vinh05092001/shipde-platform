import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { registerCodLedgerBodyDrain } from '../cod-ledger/cod-ledger-body-drain';
import type { StatementCod } from '../cod-ledger/cod-ledger-view';
import { dashboardQuery, isoDay } from './cod-dashboard-input';
import { BATCH_LIMIT, codDashboard, type StatementMeta } from './cod-dashboard-view';
import { CHUNK, CodDashboardService } from './cod-dashboard.service';

const NOW = new Date('2026-12-03T18:30:00Z'); // 01:30 on 4 December in Vietnam
const query = dashboardQuery({}, NOW);
/** No granted carrier account: every bank leg is RESTRICTED and no bank batch is read. */
const none = async () => new Set<string>();
const ship = (id: string, cod: bigint, carrier_code = 'GHN') => ({
  id,
  carrier_code,
  cod_amount: cod,
  bank_status: 'NOT_IN_BATCH' as const,
  received: null,
});
const rep = (shipment_id: string, statement_id: string, cod: bigint): StatementCod => ({
  shipment_id,
  statement_id,
  cod_vnd: cod,
});
const stmt = (id: string, end: string, carrier_code = 'GHN'): StatementMeta => ({
  id,
  carrier_code,
  period_start: new Date('2026-11-01'),
  period_end: new Date(end),
  status: 'DRAFT',
});

test('AC-DASH-04-01 totals, states and carriers follow the ledger rule; bank stays unproven', () => {
  const shipments = [
    ship('a', 250_000n),
    ship('b', 300_000n),
    ship('c', 100_000n),
    ship('d', 80_000n, 'GHTK'),
    ship('e', 50_000n, 'GHTK'),
  ];
  const reports = [
    rep('a', 'st-1', 250_000n),
    rep('b', 'st-1', 200_000n),
    rep('c', 'st-1', 100_000n),
    rep('c', 'st-2', 100_000n),
    rep('e', 'st-3', 60_000n),
  ];
  const view = codDashboard(query, shipments, reports, [
    stmt('st-1', '2026-11-30'),
    stmt('st-2', '2026-12-01'),
    stmt('st-3', '2026-11-15', 'GHTK'),
  ]);
  assert.deepEqual(view.totals, {
    shipment_count: 5,
    expected_cod_vnd: 780_000,
    // a, b and e only: the twice-reported c is never summed (FEAT-COD-01 D5).
    carrier_reported_cod_vnd: 510_000,
    difference_vnd: -90_000,
    awaiting_report_count: 1,
  });
  assert.equal(view.bank.status, 'NO_EVIDENCE');
  assert.equal(view.bank.received_cod_vnd, null);
  assert.deepEqual(
    view.states.map((s) => [s.state, s.shipment_count, s.expected_cod_vnd]),
    [
      ['AWAITING_CARRIER_REPORT', 1, 80_000],
      ['MATCHED', 1, 250_000],
      ['SHORT', 1, 300_000],
      ['OVER', 1, 50_000],
      ['MULTIPLE_STATEMENTS', 1, 100_000],
    ]
  );
  assert.deepEqual(
    view.carriers.map((c) => [c.carrier_code, c.shipment_count, c.carrier_reported_cod_vnd]),
    [
      ['GHN', 3, 450_000],
      ['GHTK', 2, 60_000],
    ]
  );
  assert.equal(view.carrier_code, null);
  assert.deepEqual([view.from, view.to], ['2026-11-05', '2026-12-04']);
});

test('AC-DASH-04-02 batches sum only the shipments they report, newest first, bank unproven', () => {
  const view = codDashboard(
    query,
    [ship('a', 250_000n), ship('c', 100_000n)],
    [rep('a', 'st-1', 250_000n), rep('c', 'st-1', 100_000n), rep('c', 'st-2', 100_000n)],
    [stmt('st-1', '2026-11-30'), stmt('st-2', '2026-12-01'), stmt('st-9', '2026-12-02')]
  );
  assert.equal(view.batch_count, 2);
  assert.deepEqual(view.batches[0], {
    statement_id: 'st-2',
    carrier_code: 'GHN',
    period_start: '2026-11-01',
    period_end: '2026-12-01',
    statement_status: 'DRAFT',
    shipment_count: 1,
    carrier_reported_cod_vnd: 100_000,
    bank_status: 'NO_EVIDENCE',
    bank_received_count: 0,
    bank_received_vnd: null,
  });
  assert.deepEqual(
    [
      view.batches[1].statement_id,
      view.batches[1].shipment_count,
      view.batches[1].carrier_reported_cod_vnd,
    ],
    ['st-1', 2, 350_000]
  );
  const many = Array.from(
    { length: BATCH_LIMIT + 5 },
    (_, i) => `st-${String(i).padStart(3, '0')}`
  );
  const big = codDashboard(
    query,
    [ship('a', 1n)],
    many.map((id) => rep('a', id, 1n)),
    many.map((id) => stmt(id, '2026-11-30'))
  );
  assert.equal(big.batch_count, BATCH_LIMIT + 5);
  assert.equal(big.batches.length, BATCH_LIMIT);
  assert.equal(big.batches[0].statement_id, 'st-000');
  // An amount that cannot be shown exactly fails instead of being rounded.
  assert.throws(() => codDashboard(query, [ship('a', 2n ** 60n)], [], []), RangeError);
});

function rejects(raw: Record<string, unknown>, field: string, code: string) {
  try {
    dashboardQuery(raw, NOW);
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    const body = JSON.stringify(e.getResponse());
    assert.match(body, new RegExp(`"field":"${field}","code":"${code}"`));
    assert.doesNotMatch(body, /0901234567/);
    return;
  }
  assert.fail(`expected ${field} ${code}`);
}

test('AC-DASH-04-03 the window is Vietnam dates, bounded, strict and never echoed', () => {
  const w = dashboardQuery({ from: '2026-12-01', to: '2026-12-02', carrier_code: 'VTP' }, NOW);
  assert.equal(w.start.toISOString(), '2026-11-30T17:00:00.000Z');
  assert.equal(w.end.toISOString(), '2026-12-02T17:00:00.000Z');
  assert.equal(w.carrier_code, 'VIETTEL_POST');
  assert.equal(dashboardQuery({ carrier_code: 'JT_EXPRESS' }, NOW).carrier_code, 'JT');
  assert.equal(dashboardQuery({ from: '2026-09-04', to: '2026-12-04' }, NOW).from, '2026-09-04');
  rejects({ from: '2026-09-03', to: '2026-12-04' }, 'to', 'RANGE_TOO_LONG');
  rejects({ from: '2026-02-30' }, 'from', 'INVALID_DATE');
  rejects({ to: ['2026-12-01'] }, 'to', 'INVALID_DATE');
  rejects({ from: '2026-12-03', to: '2026-12-02' }, 'from', 'AFTER_TO');
  rejects({ from: '2026-12-05', to: '2026-12-06' }, 'from', 'IN_FUTURE');
  rejects({ carrier_code: '0901234567' }, 'carrier_code', 'INVALID_VALUE');
  rejects({ carrier_code: ['VTP'] }, 'carrier_code', 'INVALID_VALUE');
  rejects({ carrier_code: 'constructor' }, 'carrier_code', 'INVALID_VALUE');
  rejects({ merchant_id: '0901234567' }, 'query', 'UNKNOWN_FIELD');
});

test('AC-DASH-04-03 every valid YYYY-MM-DD round-trips, including years 0000-0099', () => {
  const w = dashboardQuery({ from: '0099-06-01', to: '0099-06-02' }, NOW);
  assert.deepEqual([w.from, w.to], ['0099-06-01', '0099-06-02']);
  assert.equal(w.end.getTime() - w.start.getTime(), 2 * 24 * 60 * 60 * 1000);
  assert.equal(dashboardQuery({ from: '0000-01-01', to: '0000-01-01' }, NOW).to, '0000-01-01');
  assert.equal(dashboardQuery({ from: '0096-02-29', to: '0096-03-01' }, NOW).from, '0096-02-29');
  rejects({ from: '0099-02-29', to: '0099-03-01' }, 'from', 'INVALID_DATE');
});

test('AC-DASH-04-03 the default window never reaches before 0000-01-01', () => {
  const w = dashboardQuery({ to: '0000-01-01' }, NOW);
  assert.deepEqual([w.from, w.to], ['0000-01-01', '0000-01-01']);
  // The instant range is clamped to 0000-01-01T00:00Z, the first instant a row can carry.
  assert.equal(w.end.getTime() - w.start.getTime(), 17 * 60 * 60 * 1000);
  assert.equal(dashboardQuery({ to: '0000-01-15' }, NOW).from, '0000-01-01');
  assert.equal(dashboardQuery({ to: '0000-01-30' }, NOW).from, '0000-01-01');
  assert.equal(dashboardQuery({ to: '0000-01-31' }, NOW).from, '0000-01-02');
  assert.equal(isoDay(Date.parse('9999-12-31T00:00:00Z')), '9999-12-31');
  assert.throws(() => isoDay(Date.parse('-000001-12-31T00:00:00Z')));
  assert.throws(() => isoDay(Date.parse('+010000-01-01T00:00:00Z')));
});

test('AC-DASH-04-03 the Prisma delivered_at filter stays inside 0000-01-01..9999-12-31', async () => {
  const filters: { gte: Date; lt: Date }[] = [];
  const tx = {
    shipment: {
      findMany: async (args: { where: { AND: { delivered_at: { gte: Date; lt: Date } }[] } }) => {
        filters.push(args.where.AND[1].delivered_at);
        return [];
      },
    },
    statementRow: { groupBy: async () => [] },
  };
  const service = new CodDashboardService({} as never, {} as never) as unknown as {
    collect: (...a: unknown[]) => Promise<unknown>;
  };
  await service.collect(tx, 'm-1', {}, dashboardQuery({ to: '0000-01-01' }, NOW), none);
  const far = new Date('9999-12-31T00:00:00Z');
  await service.collect(tx, 'm-1', {}, dashboardQuery({ to: '9999-12-31' }, far), none);
  // Prisma's DateTime parser needs a four-digit year: no `-000001-...` or `+010000-...` reaches it.
  assert.deepEqual(
    filters.map((f) => [f.gte.toISOString(), f.lt.toISOString()]),
    [
      ['0000-01-01T00:00:00.000Z', '0000-01-01T17:00:00.000Z'],
      ['9999-12-01T17:00:00.000Z', '9999-12-31T17:00:00.000Z'],
    ]
  );
});

test('AC-DASH-04-04 shipments are read in id chunks inside the same snapshot', async () => {
  const calls: unknown[] = [];
  const first = Array.from({ length: CHUNK }, (_, i) => ship(`s${String(i).padStart(5, '0')}`, 1n));
  const tx = {
    shipment: {
      findMany: async (args: { where: { AND: Record<string, unknown>[] } }) => {
        calls.push(args.where.AND[3]);
        return calls.length === 1 ? first : [ship('z', 2n)];
      },
    },
    statementRow: { groupBy: async () => [] },
  };
  const service = new CodDashboardService({} as never, {} as never) as unknown as {
    collect: (...a: unknown[]) => Promise<{ shipments: unknown[] }>;
  };
  const { shipments } = await service.collect(tx, 'm-1', {}, query, none);
  assert.equal(shipments.length, CHUNK + 1);
  assert.deepEqual(calls, [{}, { id: { gt: first[CHUNK - 1].id } }]);
});

test('AC-DASH-04-05 a body sent to the dashboard GET is drained before the JSON parser', () => {
  let handler: ((req: unknown, res: unknown, next: () => void) => void) | undefined;
  registerCodLedgerBodyDrain({ use: (fn: typeof handler) => (handler = fn) });
  let resumed = 0;
  const req = (path: string) => ({
    path,
    readableEnded: false,
    on: () => {},
    resume: () => resumed++,
  });
  let passed = 0;
  handler?.(req('/api/v1/cod-ledger/dashboard'), {}, () => passed++);
  handler?.(req('/API/V1/COD-LEDGER/DASHBOARD/'), {}, () => passed++);
  handler?.(req('/api/v1/cod-ledger/dashboards'), {}, () => passed++);
  assert.deepEqual([resumed, passed], [2, 1]);
});
