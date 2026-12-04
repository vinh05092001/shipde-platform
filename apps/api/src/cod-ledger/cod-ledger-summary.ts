import type { CodLedgerState, CodLedgerSummary, CodLedgerTotals } from '@shipde/contracts';
import { ledgerState, type StatementCod, vnd } from './cod-ledger-view';

/** CodLedgerState order: one summary row per state, even with no line (D19). */
const STATES: readonly CodLedgerState[] = [
  'AWAITING_CARRIER_REPORT',
  'MATCHED',
  'SHORT',
  'OVER',
  'MULTIPLE_STATEMENTS',
];
const SINGLE = new Set<CodLedgerState>(['MATCHED', 'SHORT', 'OVER']);

/** One line of the filtered set: its expected COD, carrier reports and D17 bank-received amount. */
export type SummaryLine = { id: string; cod_amount: bigint; received: bigint | null };

type Acc = { count: number; expected: bigint; reported: bigint; banked: number; received: bigint };
const acc = (): Acc => ({ count: 0, expected: 0n, reported: 0n, banked: 0, received: 0n });

function totals(a: Acc, reported: boolean): CodLedgerTotals {
  return {
    shipment_count: a.count,
    expected_cod_vnd: vnd(a.expected),
    carrier_reported_cod_vnd: reported ? vnd(a.reported) : null,
    bank_received_count: a.banked,
    bank_received_cod_vnd: vnd(a.received),
  };
}

/**
 * D19: totals per ledger state over every line of the period (not the page). Reported COD is the
 * single-statement amount of MATCHED, SHORT and OVER lines; AWAITING_CARRIER_REPORT has none and
 * MULTIPLE_STATEMENTS is never summed (D5), so both rows give null and the total covers the three
 * single-statement states only. Bank-received sums D17 amounts only.
 */
export function ledgerSummary(
  period: { from: string; to: string },
  lines: SummaryLine[],
  reports: StatementCod[]
): CodLedgerSummary {
  const byShipment = new Map<string, StatementCod[]>();
  for (const r of reports)
    byShipment.set(r.shipment_id, [...(byShipment.get(r.shipment_id) ?? []), r]);
  const total = acc();
  const rows = new Map(STATES.map((s) => [s, acc()]));
  for (const line of lines) {
    const own = byShipment.get(line.id) ?? [];
    const state = ledgerState(line.cod_amount, own);
    const reported = SINGLE.has(state) ? own.reduce((sum, r) => sum + r.cod_vnd, 0n) : 0n;
    for (const a of [total, rows.get(state) as Acc]) {
      a.count += 1;
      a.expected += line.cod_amount;
      a.reported += reported;
      if (line.received !== null) {
        a.banked += 1;
        a.received += line.received;
      }
    }
  }
  return {
    from: period.from,
    to: period.to,
    states: STATES.map((state) => ({
      state,
      totals: totals(rows.get(state) as Acc, SINGLE.has(state)),
    })),
    total: totals(total, true),
  };
}
