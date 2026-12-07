import type { StatementWaybillProcessingStatus } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { invalidQuery, paging, splitQuery } from '../carrier-statements/statement-read-query';
import type { ProcessingStatus } from './waybill-status';

/** One waybill of a statement as the D8 grouping query returns it (ids as text). */
export interface StatusGroupRow {
  waybill: string;
  first_row: number;
  line_count: number;
  /** Lines whose automatic result is AMBIGUOUS and that hold no active manual link. */
  ambiguous_lines: number;
  /** Distinct shipments named by the lines: the active link, else a MATCHED automatic result. */
  shipment_count: number;
  /** The single named shipment when shipment_count is 1. */
  shipment_id: string | null;
}

export type ImportStatus = 'STAGED' | 'BLOCKED';

/**
 * FEAT-MAT-04 D8: one status per waybill of one statement, in the D3 order. A BLOCKED statement's
 * evidence is unusable (DATA_INCOMPLETE). On a STAGED statement an unresolved AMBIGUOUS line or two
 * named shipments are AMBIGUOUS (never pick one), one shipment is MATCHED, none is CARRIER_ONLY.
 * SOURCE_ONLY needs the period's shipments and never comes from a statement (A3).
 */
export function decideStatementWaybill(
  importStatus: ImportStatus,
  group: Pick<StatusGroupRow, 'ambiguous_lines' | 'shipment_count'>
): Exclude<ProcessingStatus, 'SOURCE_ONLY'> {
  if (importStatus === 'BLOCKED') return 'DATA_INCOMPLETE';
  if (group.ambiguous_lines > 0 || group.shipment_count > 1) return 'AMBIGUOUS';
  return group.shipment_count === 1 ? 'MATCHED' : 'CARRIER_ONLY';
}

/** D10: a MATCHED item names its shipment only when the caller may read it; others name none. */
export function statusItem(
  importStatus: ImportStatus,
  row: StatusGroupRow,
  visible: ReadonlySet<string>
): StatementWaybillProcessingStatus {
  const status = decideStatementWaybill(importStatus, row);
  const inScope = row.shipment_id !== null && visible.has(row.shipment_id);
  return {
    normalized_waybill: row.waybill,
    status,
    first_row_number: row.first_row,
    line_count: row.line_count,
    matched_shipment:
      status === 'MATCHED' ? { id: inScope ? row.shipment_id : null, in_scope: inScope } : null,
  };
}

/** The shipments MATCHED items of a page name, without repeats (D10 scope check). */
export function matchedShipments(importStatus: ImportStatus, rows: readonly StatusGroupRow[]) {
  const ids = rows.flatMap((r) =>
    r.shipment_id && decideStatementWaybill(importStatus, r) === 'MATCHED' ? [r.shipment_id] : []
  );
  return [...new Set(ids)];
}

const STATEMENT_STATUSES = ['MATCHED', 'CARRIER_ONLY', 'AMBIGUOUS', 'DATA_INCOMPLETE'] as const;
export type StatementStatus = (typeof STATEMENT_STATUSES)[number];

/** D11: page and status parameters are strict and may appear once each. */
export function statusQuery(url: string) {
  const params = splitQuery(url, ['limit', 'cursor', 'status']);
  const rawStatus = params.get('status');
  const status = STATEMENT_STATUSES.find((candidate) => candidate === rawStatus) ?? null;
  if (rawStatus !== undefined && status === null) invalidQuery('status', 'INVALID_FORMAT');
  return { ...paging(params), status };
}

/** D11: preserve old unfiltered cursors and bind filtered cursors to their status. */
export function statusBinding(
  merchantId: string,
  importId: string,
  status: StatementStatus | null = null
) {
  const binding = ['waybill-processing-statuses', merchantId.toLowerCase(), importId];
  return status === null ? binding : [...binding, status];
}

/** D9: a STAGED statement whose lines were never matched has no snapshot to read. */
export function matchNotRun(): never {
  throw new CanonicalApiException(
    409,
    'WAYBILL_MATCH_NOT_RUN',
    'Bảng kê chưa được đối soát vận đơn, hãy chạy đối soát trước'
  );
}
