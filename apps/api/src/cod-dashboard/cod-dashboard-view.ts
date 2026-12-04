import type {
  CodDashboard,
  CodDashboardAmounts,
  CodDashboardBatch,
  CodLedgerState,
} from '@shipde/contracts';
import { ledgerState, vnd, type StatementCod } from '../cod-ledger/cod-ledger-view';
import { type BankFacts, bankBlock, evidence } from './cod-dashboard-bank';
import { type DashboardQuery, isoDay } from './cod-dashboard-input';

/** A DELIVERED shipment with COD inside the window and the caller's scope (D3), with its bank leg (D9). */
export type DashboardShipment = BankFacts & { id: string; carrier_code: string };

/** One carrier statement (a settlement batch) of the session shop (D5). */
export type StatementMeta = {
  id: string;
  carrier_code: string;
  period_start: Date;
  period_end: Date;
  status: string;
};

/** D5: the batch list keeps the 100 most recent statements; `batch_count` gives the full number. */
export const BATCH_LIMIT = 100;
const STATES: readonly CodLedgerState[] = [
  'AWAITING_CARRIER_REPORT',
  'MATCHED',
  'SHORT',
  'OVER',
  'MULTIPLE_STATEMENTS',
];

type Acc = { count: number; expected: bigint; reported: bigint; covered: bigint; awaiting: number };
const acc = (): Acc => ({ count: 0, expected: 0n, reported: 0n, covered: 0n, awaiting: 0 });

/**
 * D3: reported amounts and the difference cover only shipments one statement reports (MATCHED,
 * SHORT, OVER), exactly as the ledger line does; MULTIPLE_STATEMENTS is never summed.
 */
function amounts(a: Acc): CodDashboardAmounts {
  return {
    shipment_count: a.count,
    expected_cod_vnd: vnd(a.expected),
    carrier_reported_cod_vnd: vnd(a.reported),
    difference_vnd: vnd(a.reported - a.covered),
    awaiting_report_count: a.awaiting,
  };
}

const day = (d: Date) => isoDay(d.getTime());

/**
 * Pure aggregate of the Batch/COD dashboard (D3-D6). Each shipment's ledger state comes from the
 * FEAT-COD-01 rule; batches sum only the in-scope window shipments each statement reports. The bank
 * leg comes only from each shipment's FEAT-COD-01 bank leg, never from a carrier report (D9-D12).
 */
export function codDashboard(
  query: DashboardQuery,
  shipments: DashboardShipment[],
  reports: StatementCod[],
  statements: StatementMeta[]
): CodDashboard {
  const byShipment = new Map<string, StatementCod[]>();
  for (const r of reports) {
    const list = byShipment.get(r.shipment_id);
    if (list) list.push(r);
    else byShipment.set(r.shipment_id, [r]);
  }
  const total = acc();
  const carriers = new Map<string, Acc>();
  const states = new Map(STATES.map((s) => [s, { count: 0, expected: 0n }]));
  for (const s of shipments) {
    const own = byShipment.get(s.id) ?? [];
    const state = ledgerState(s.cod_amount, own);
    const carrier = carriers.get(s.carrier_code) ?? acc();
    carriers.set(s.carrier_code, carrier);
    for (const a of [total, carrier]) {
      a.count += 1;
      a.expected += s.cod_amount;
      if (state === 'AWAITING_CARRIER_REPORT') a.awaiting += 1;
      if (state === 'MATCHED' || state === 'SHORT' || state === 'OVER') {
        a.reported += own.reduce((sum, r) => sum + r.cod_vnd, 0n);
        a.covered += s.cod_amount;
      }
    }
    const bucket = states.get(state) as { count: number; expected: bigint };
    bucket.count += 1;
    bucket.expected += s.cod_amount;
  }
  const byId = new Map(shipments.map((s) => [s.id, s]));
  const perBatch = new Map<string, { shipments: Set<string>; reported: bigint }>();
  for (const r of reports) {
    const b = perBatch.get(r.statement_id) ?? { shipments: new Set<string>(), reported: 0n };
    perBatch.set(r.statement_id, b);
    b.shipments.add(r.shipment_id);
    b.reported += r.cod_vnd;
  }
  const batches: CodDashboardBatch[] = statements
    .filter((st) => perBatch.has(st.id))
    .sort((a, b) => b.period_end.getTime() - a.period_end.getTime() || (a.id < b.id ? -1 : 1))
    .map((st) => {
      const b = perBatch.get(st.id) as { shipments: Set<string>; reported: bigint };
      // D11: the batch's own dashboard shipments only.
      const bank = evidence([...b.shipments].map((id) => byId.get(id) as BankFacts));
      return {
        statement_id: st.id,
        carrier_code: st.carrier_code as CodDashboardBatch['carrier_code'],
        period_start: day(st.period_start),
        period_end: day(st.period_end),
        statement_status: st.status,
        shipment_count: b.shipments.size,
        carrier_reported_cod_vnd: vnd(b.reported),
        bank_status: bank.status,
        bank_received_count: bank.count,
        bank_received_vnd: bank.amount,
      };
    });
  return {
    from: query.from,
    to: query.to,
    carrier_code: query.carrier_code ?? null,
    totals: amounts(total),
    bank: bankBlock(shipments),
    states: STATES.map((state) => {
      const b = states.get(state) as { count: number; expected: bigint };
      return { state, shipment_count: b.count, expected_cod_vnd: vnd(b.expected) };
    }),
    carriers: [...carriers.keys()].sort().map((code) => ({
      carrier_code: code as CodDashboardBatch['carrier_code'],
      ...amounts(carriers.get(code) as Acc),
    })),
    batch_count: batches.length,
    batches: batches.slice(0, BATCH_LIMIT),
  };
}
