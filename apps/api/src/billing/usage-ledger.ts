import type { UsageStatementLine } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { linePrice, type PriceColumns } from './usage-price';

/** D2: a billing period is one calendar month in Vietnam time (UTC+07:00, no daylight saving). */
export const USAGE_TIMEZONE = 'Asia/Ho_Chi_Minh';
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
const PAGE = /^[1-9]\d{0,5}$/;
export const MAX_PAGE = 100000;
export const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

/** D7: adjustment kinds and the units each moves; the CHECK in the migration lists the same kinds. */
export const ADJUSTMENT_UNITS: Readonly<Record<string, -1 | 1>> = Object.freeze({
  WAIVER: -1,
  REINSTATEMENT: 1,
});
/** The CHECK list of billing_adjustments.reason_code. */
export const ADJUSTMENT_REASONS = ['AUDIT_REVERSED', 'DUPLICATE_WAYBILL', 'GOODWILL', 'CORRECTION'];

/** Field names only: a submitted value never enters an error. */
function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số bảng kê phí sử dụng không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

function pageNumber(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'string' || !PAGE.test(raw)) invalid(field);
  const n = Number(raw);
  if (n > max) invalid(field);
  return n;
}

export type UsageQuery = {
  period: string;
  from: Date;
  to: Date;
  page: number;
  page_size: number;
};

/**
 * D2/D3: `period` (YYYY-MM, year 2000 or later) is required; `page` 1..100000 and `page_size`
 * 1..200 (default 50) are optional. A repeated key arrives as an array and is refused. The bounds
 * are the first instant of the month and of the next month, both at 00:00 Vietnam time.
 */
export function usageQuery(query: Record<string, unknown>): UsageQuery {
  const raw = Object.hasOwn(query, 'period') ? query.period : undefined;
  const m = typeof raw === 'string' ? PERIOD.exec(raw) : null;
  if (!m || Number(m[1]) < 2000) invalid('period');
  const year = Number(m[1]);
  const month = Number(m[2]);
  const page = pageNumber(
    Object.hasOwn(query, 'page') ? query.page : undefined,
    1,
    MAX_PAGE,
    'page'
  );
  const page_size = pageNumber(
    Object.hasOwn(query, 'page_size') ? query.page_size : undefined,
    DEFAULT_PAGE_SIZE,
    MAX_PAGE_SIZE,
    'page_size'
  );
  return {
    period: m[0],
    from: new Date(Date.UTC(year, month - 1, 1) - VN_OFFSET_MS),
    to: new Date(Date.UTC(year, month, 1) - VN_OFFSET_MS),
    page,
    page_size,
  };
}

/** One ledger row as the union query returns it (D4), with its charge's price version (D17). */
export type LedgerRow = PriceColumns & {
  kind: string;
  id: string;
  occurred_at: Date;
  billable_event_id: string;
  waybill: string;
  carrier_account_id: string;
  shipment_id: string;
  statement_id: string;
  statement_row_id: string;
  source_type?: string;
  source_import_line_id?: string | null;
  source_line_number?: number | null;
  billed_at: Date;
  reason_code: string | null;
};

/**
 * D4: why the line exists. A charge is the waybill's first conclusive audit; an adjustment names
 * its kind and reason and points at the charge it adjusts, whose evidence it repeats. The line
 * number is null once the evidence row no longer exists (the ledger is never rewritten).
 */
export function ledgerLine(
  row: LedgerRow,
  lineNumbers: ReadonlyMap<string, number>,
  includeSource = false
) {
  const sourceType = row.source_type ?? 'LEGACY_STATEMENT_ROW';
  const promoted = sourceType === 'PROMOTED_IMPORT_LINE';
  if (
    (!promoted && sourceType !== 'LEGACY_STATEMENT_ROW') ||
    (promoted && (!row.source_import_line_id || !row.source_line_number))
  )
    throw new Error('Unknown usage evidence source');
  const charge = row.kind === 'CHARGE';
  const units = charge
    ? 1
    : Object.hasOwn(ADJUSTMENT_UNITS, row.kind) && ADJUSTMENT_UNITS[row.kind];
  const reason = charge ? 'FIRST_CONCLUSIVE_AUDIT' : row.reason_code;
  // The table CHECKs make these unreachable; an unknown value fails closed (500), never a guess.
  if (!units || reason === null || (!charge && !ADJUSTMENT_REASONS.includes(reason)))
    throw new Error('Unknown billing ledger row');
  const line: UsageStatementLine = {
    kind: row.kind as UsageStatementLine['kind'],
    id: row.id,
    occurred_at: row.occurred_at.toISOString(),
    units,
    reason_code: reason as UsageStatementLine['reason_code'],
    waybill: row.waybill,
    carrier_account_id: row.carrier_account_id,
    billable_event_id: row.billable_event_id,
    evidence: {
      statement_id: row.statement_id,
      statement_row_id: row.statement_row_id,
      line_number: promoted
        ? (row.source_line_number ?? null)
        : (lineNumbers.get(row.statement_row_id) ?? null),
      ...(includeSource && {
        source_type: sourceType,
        ...(promoted && { source_import_line_id: row.source_import_line_id ?? undefined }),
      }),
      shipment_id: row.shipment_id,
      billed_at: row.billed_at.toISOString(),
    },
    ...linePrice(row, units),
  };
  return line;
}

/** D6: period totals in billable units. Net can be negative when older charges are waived. */
export function usageTotals(charges: number, waivers: number, reinstatements: number) {
  return {
    charged_waybills: charges,
    waived: waivers,
    reinstated: reinstatements,
    net_units: charges - waivers + reinstatements,
  };
}
