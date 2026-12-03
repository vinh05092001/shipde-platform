import type { CodLedgerEntry, CodLedgerState } from '@shipde/contracts';

/** A DELIVERED shipment with a COD amount, as the ledger reads it (D3). */
export type LedgerShipment = {
  id: string;
  tracking_code: string;
  order_code: string;
  carrier_code: string;
  cod_amount: bigint;
  delivered_at: Date | null;
};

/** Sum of exact-matched statement COD for one shipment within one carrier statement (D4). */
export type StatementCod = { shipment_id: string; statement_id: string; cod_vnd: bigint };

/**
 * Money leaves as integer VND numbers. An amount outside the safe-integer range cannot be shown
 * exactly, so the request fails (500 INTERNAL_ERROR) instead of rounding a ledger figure.
 */
export function vnd(value: bigint): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n)) throw new RangeError('COD amount outside the safe integer range');
  return n;
}

/**
 * D5 ledger state. No exact-matched statement row: AWAITING_CARRIER_REPORT. Rows from more than one
 * statement: MULTIPLE_STATEMENTS (a revised or duplicate statement must be reviewed, never summed
 * into a silent match). One statement: MATCHED, SHORT or OVER by comparing exact integer amounts.
 */
export function ledgerState(expected: bigint, reports: StatementCod[]): CodLedgerState {
  if (reports.length === 0) return 'AWAITING_CARRIER_REPORT';
  if (new Set(reports.map((r) => r.statement_id)).size > 1) return 'MULTIPLE_STATEMENTS';
  const reported = reports.reduce((sum, r) => sum + r.cod_vnd, 0n);
  if (reported === expected) return 'MATCHED';
  return reported < expected ? 'SHORT' : 'OVER';
}

/**
 * One ledger line: expected (source order COD on the shipment) against carrier-reported COD. Amounts
 * from distinct statements stay separate (D5): `statement_reports` lists each statement's sum, and the
 * single reported amount and difference are given only when exactly one statement reports the line.
 */
export function ledgerEntry(shipment: LedgerShipment, all: StatementCod[]): CodLedgerEntry {
  const reports = all.filter((r) => r.shipment_id === shipment.id);
  const perStatement = new Map<string, bigint>();
  for (const r of reports)
    perStatement.set(r.statement_id, (perStatement.get(r.statement_id) ?? 0n) + r.cod_vnd);
  const statements = [...perStatement.keys()].sort();
  const reported = statements.length === 1 ? (perStatement.get(statements[0]) as bigint) : null;
  return {
    shipment_id: shipment.id,
    tracking_code: shipment.tracking_code,
    order_code: shipment.order_code,
    carrier_code: shipment.carrier_code as CodLedgerEntry['carrier_code'],
    delivered_at: shipment.delivered_at ? shipment.delivered_at.toISOString() : null,
    expected_cod_vnd: vnd(shipment.cod_amount),
    carrier_reported_cod_vnd: reported === null ? null : vnd(reported),
    difference_vnd: reported === null ? null : vnd(reported - shipment.cod_amount),
    statement_count: statements.length,
    statement_reports: statements.map((statement_id) => ({
      statement_id,
      carrier_reported_cod_vnd: vnd(perStatement.get(statement_id) as bigint),
    })),
    state: ledgerState(shipment.cod_amount, reports),
  };
}
