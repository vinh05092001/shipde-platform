import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CodLedgerBankStatus } from '@shipde/contracts';
import type { BatchHit } from '../cod-ledger/cod-bank-leg';
import type { StatementCod } from '../cod-ledger/cod-ledger-view';
import { dashboardQuery } from './cod-dashboard-input';
import { codDashboard, type StatementMeta } from './cod-dashboard-view';
import { CHUNK, CodDashboardService } from './cod-dashboard.service';

const NOW = new Date('2026-12-03T18:30:00Z');
const query = dashboardQuery({}, NOW);
const ship = (
  id: string,
  cod: bigint,
  bank_status: CodLedgerBankStatus = 'NOT_IN_BATCH',
  received: bigint | null = null
) => ({ id, carrier_code: 'GHN', cod_amount: cod, bank_status, received });
const rep = (shipment_id: string, statement_id: string, cod: bigint): StatementCod => ({
  shipment_id,
  statement_id,
  cod_vnd: cod,
});
const stmt = (id: string, end: string): StatementMeta => ({
  id,
  carrier_code: 'GHN',
  period_start: new Date('2026-11-01'),
  period_end: new Date(end),
  status: 'RECONCILED',
});

test('AC-DASH-04-07 the bank block counts every bank leg once and sums RECEIVED only', () => {
  const shipments = [
    ship('a', 250_000n, 'RECEIVED', 250_000n),
    ship('b', 300_000n, 'PARTIALLY_RECEIVED'),
    ship('c', 100_000n, 'RECEIVED', 95_000n),
    ship('d', 80_000n, 'AWAITING_BANK'),
    ship('e', 50_000n),
  ];
  // c is reported on two statements (MULTIPLE_STATEMENTS): its carrier figure is never summed,
  // but its bank leg is independent and counts once (BR-BAT-01).
  const reports = [
    rep('a', 'st-1', 250_000n),
    rep('b', 'st-1', 300_000n),
    rep('c', 'st-1', 100_000n),
    rep('c', 'st-2', 100_000n),
  ];
  const view = codDashboard(query, shipments, reports, [
    stmt('st-1', '2026-11-30'),
    stmt('st-2', '2026-12-01'),
  ]);
  assert.deepEqual(view.bank, {
    status: 'PARTLY_EVIDENCED',
    received_cod_vnd: 345_000,
    received_count: 2,
    statuses: [
      { bank_status: 'NOT_IN_BATCH', shipment_count: 1, expected_cod_vnd: 50_000 },
      { bank_status: 'MULTIPLE_BATCHES', shipment_count: 0, expected_cod_vnd: 0 },
      { bank_status: 'RESTRICTED', shipment_count: 0, expected_cod_vnd: 0 },
      { bank_status: 'NO_TRANSFER_DUE', shipment_count: 0, expected_cod_vnd: 0 },
      { bank_status: 'AWAITING_BANK', shipment_count: 1, expected_cod_vnd: 80_000 },
      { bank_status: 'PARTIALLY_RECEIVED', shipment_count: 1, expected_cod_vnd: 300_000 },
      { bank_status: 'RECEIVED', shipment_count: 2, expected_cod_vnd: 350_000 },
    ],
  });
  // The carrier leg is unchanged by the bank leg.
  assert.equal(view.totals.carrier_reported_cod_vnd, 550_000);
  const all = codDashboard(query, [ship('a', 1n, 'RECEIVED', 1n)], [], []);
  assert.deepEqual(
    [all.bank.status, all.bank.received_cod_vnd, all.bank.received_count],
    ['EVIDENCED', 1, 1]
  );
  const none = codDashboard(query, [ship('a', 1n, 'NO_TRANSFER_DUE')], [], []);
  assert.deepEqual([none.bank.status, none.bank.received_cod_vnd], ['NO_EVIDENCE', null]);
  const empty = codDashboard(query, [], [], []);
  assert.deepEqual([empty.bank.status, empty.bank.received_count], ['NO_EVIDENCE', 0]);
  assert.throws(() => codDashboard(query, [ship('a', 1n, 'RECEIVED', 2n ** 60n)], [], []));
});

test('AC-DASH-04-08 each batch states the bank evidence of its own shipments only', () => {
  const view = codDashboard(
    query,
    [
      ship('a', 250_000n, 'RECEIVED', 250_000n),
      ship('b', 300_000n, 'AWAITING_BANK'),
      ship('c', 100_000n, 'RECEIVED', 100_000n),
      ship('d', 80_000n, 'RESTRICTED'),
    ],
    [
      rep('a', 'st-1', 250_000n),
      rep('b', 'st-1', 300_000n),
      rep('c', 'st-2', 100_000n),
      rep('d', 'st-3', 80_000n),
    ],
    [stmt('st-1', '2026-11-30'), stmt('st-2', '2026-12-01'), stmt('st-3', '2026-11-20')]
  );
  assert.deepEqual(
    view.batches.map((b) => [
      b.statement_id,
      b.bank_status,
      b.bank_received_count,
      b.bank_received_vnd,
    ]),
    [
      ['st-2', 'EVIDENCED', 1, 100_000],
      ['st-1', 'PARTLY_EVIDENCED', 1, 250_000],
      ['st-3', 'NO_EVIDENCE', 0, null],
    ]
  );
});

test('AC-DASH-04-09 bank legs per chunk: granted accounts only, ungranted ones RESTRICTED', async () => {
  const first = Array.from({ length: CHUNK }, (_, i) => ({
    id: `s${String(i).padStart(5, '0')}`,
    tracking_code: `W${i}`,
    carrier_code: 'GHN',
    carrier_account_id: i === 0 ? 'acc-hidden' : 'acc-1',
    cod_amount: 100_000n,
  }));
  const last = [{ ...first[1], id: 'z', tracking_code: 'WZ' }];
  const asked: string[][] = [];
  const hit = (shipment_id: string, allocated: bigint): BatchHit => ({
    shipment_id,
    carrier_statement_import_id: '00000000-0000-4000-8000-000000000001',
    batch_ref: 'B1',
    line_cod_vnd: 100_000n,
    net_vnd: 90_000n,
    allocated_vnd: allocated,
  });
  let page = 0;
  const tx = {
    shipment: { findMany: async () => (page++ === 0 ? first : last) },
    statementRow: { groupBy: async () => [] },
    $queryRaw: async (_s: TemplateStringsArray, ...values: unknown[]) => {
      asked.push(values[0] as string[]);
      return asked.length === 1 ? [hit('s00001', 90_000n), hit('s00002', 0n)] : [hit('z', 90_000n)];
    },
  };
  const granted = async (ids: string[]) => new Set(ids.filter((id) => id === 'acc-1'));
  const service = new CodDashboardService({} as never, {} as never) as unknown as {
    collect: (...a: unknown[]) => Promise<{
      shipments: { id: string; bank_status: string; received: bigint | null }[];
    }>;
  };
  const { shipments } = await service.collect(tx, 'm-1', {}, query, granted);
  assert.equal(shipments.length, CHUNK + 1);
  // Two chunks, two bank reads; the ungranted account's shipment is never sent to the bank read.
  assert.equal(asked.length, 2);
  assert.equal(asked[0].length, CHUNK - 1);
  assert.ok(!asked[0].includes('s00000'));
  const by = new Map(shipments.map((s) => [s.id, [s.bank_status, s.received]]));
  assert.deepEqual(by.get('s00000'), ['RESTRICTED', null]);
  assert.deepEqual(by.get('s00001'), ['RECEIVED', 100_000n]);
  assert.deepEqual(by.get('s00002'), ['AWAITING_BANK', null]);
  assert.deepEqual(by.get('s00003'), ['NOT_IN_BATCH', null]);
  assert.deepEqual(by.get('z'), ['RECEIVED', 100_000n]);
});
