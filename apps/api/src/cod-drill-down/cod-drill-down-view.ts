import type { MatchingStatusEnum } from '@prisma/client';
import type { CodDrillDownRule, CodDrillDownSourceRow } from '@shipde/contracts';
import { vnd } from '../cod-ledger/cod-ledger-view';

/** D4: the only match status that counts as a carrier report (FEAT-COD-01 D4). */
export const COUNTED_MATCH_STATUS = 'MATCHED_EXACT' satisfies MatchingStatusEnum;
/** D4: the rule that turns counted rows into the ledger state (FEAT-COD-01 D5). */
export const COD_LEDGER_RULE_ID = 'FEAT-COD-01/D5' as const;
/** D5: source rows returned per drill-down; the summary and rule counts always cover every row. */
export const SOURCE_ROW_LIMIT = 200;

/** A statement row linked to the shipment, with the statement it came from (D3). */
export type SourceRecord = {
  id: string;
  statement_id: string;
  line_number: number;
  tracking_code: string;
  order_code: string | null;
  fee_type: string;
  cod_collected: bigint;
  cod_paid_at: Date | null;
  match_status: MatchingStatusEnum;
  statement: {
    carrier_account_id: string;
    period_start: Date;
    period_end: Date;
    checksum: string;
    status: string;
    created_at: Date;
  };
};

/** A PostgreSQL `date` column read by Prisma: midnight UTC, shown as YYYY-MM-DD. */
const day = (value: Date) => value.toISOString().slice(0, 10);

/**
 * One source row with its evidence (D3, D6): where the line sits in which imported file (statement
 * id, line number and the file's SHA-256), what it reported, how matching linked it, and whether the
 * ledger rule counted it. The raw carrier payload is never returned (D6).
 */
export function sourceRow(r: SourceRecord): CodDrillDownSourceRow {
  return {
    statement_row_id: r.id,
    statement_id: r.statement_id,
    line_number: r.line_number,
    tracking_code: r.tracking_code,
    order_code: r.order_code,
    fee_type: r.fee_type,
    cod_collected_vnd: vnd(r.cod_collected),
    cod_paid_at: r.cod_paid_at ? day(r.cod_paid_at) : null,
    match_status: r.match_status,
    counted: r.match_status === COUNTED_MATCH_STATUS,
    evidence: {
      carrier_account_id: r.statement.carrier_account_id,
      period_start: day(r.statement.period_start),
      period_end: day(r.statement.period_end),
      file_sha256: r.statement.checksum,
      statement_status: r.statement.status,
      imported_at: r.statement.created_at.toISOString(),
    },
  };
}

/** Row counts per match status over every linked row of the shipment (not just the returned page). */
export type StatusCount = { match_status: MatchingStatusEnum; rows: number };

/** D4: which rule produced the summary state and how many linked rows it counted or left out. */
export function drillRule(counts: StatusCount[]): CodDrillDownRule {
  const counted = counts
    .filter((c) => c.match_status === COUNTED_MATCH_STATUS)
    .reduce((n, c) => n + c.rows, 0);
  const total = counts.reduce((n, c) => n + c.rows, 0);
  return {
    rule_id: COD_LEDGER_RULE_ID,
    counted_match_status: COUNTED_MATCH_STATUS,
    counted_row_count: counted,
    excluded_row_count: total - counted,
  };
}
