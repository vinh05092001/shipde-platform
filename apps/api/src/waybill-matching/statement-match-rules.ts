import type { StatementWaybillMatch } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { CANDIDATE_LIMIT } from './waybill-match.service';
import {
  WAYBILL_NORMALIZATION_VERSION,
  WAYBILL_TRIM_CHARS,
  decideExactMatch,
  normalizeWaybill,
  type MatchStatus,
} from './waybill-match';

/** D9: the closed status vocabulary, one stored result per statement line. */
export const MATCH_STATUSES = ['MATCHED', 'NO_MATCH', 'AMBIGUOUS'] as const;

/**
 * D12: the D2 trim set as one constant PostgreSQL literal (`E'\uXXXX…'`). The expression index and
 * the bulk read must spell the expression with the same constant (a bound parameter never matches an
 * index expression), so the migration carries exactly this text; a unit test compares the two.
 */
export const TRIM_SQL_LITERAL = `E'${Array.from(
  WAYBILL_TRIM_CHARS,
  (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`
).join('')}'`;
/** D12: the indexed expression over `shipments.tracking_code`. */
export const NORMALIZED_TRACKING_SQL = `upper(btrim(tracking_code, ${TRIM_SQL_LITERAL}) COLLATE "C")`;

export type LineCandidate = {
  id: string;
  tracking_code: string;
  branch_id: string | null;
  warehouse_id: string | null;
  normalized: string;
};

export type LineResult = {
  row_number: number;
  waybill: string;
  normalization_version: number;
  rule: 'PRIMARY_EXACT';
  status: MatchStatus;
  reason: 'NO_CANDIDATE' | 'AMBIGUOUS_CANDIDATES' | null;
  shipment_id: string | null;
};

const corrupt = (message: string): never => {
  throw new CanonicalApiException(500, 'INTERNAL_ERROR', message, false);
};

/** The normalized waybill of a staged line; a STAGED import has none without one (IMP-04 D9). */
export function lineWaybill(waybill: string | null): string {
  return normalizeWaybill(waybill) ?? corrupt('Dòng bảng kê thiếu mã vận đơn');
}

/**
 * D8: the A1 primary exact rule for each line, over the candidates read for its normalized code. The
 * read returns at most CANDIDATE_LIMIT + 1 rows per code (window rank); more than the limit is a
 * capped read and AMBIGUOUS, exactly as the single lookup decides. A primary miss is NO_CANDIDATE.
 */
export function decideLines(
  lines: { row_number: number; waybill: string }[],
  candidates: LineCandidate[]
): LineResult[] {
  const byCode = new Map<string, LineCandidate[]>();
  for (const c of candidates) {
    const group = byCode.get(c.normalized);
    if (group) group.push(c);
    else byCode.set(c.normalized, [c]);
  }
  return lines.map(({ row_number, waybill }) => {
    const group = byCode.get(waybill) ?? [];
    const truncated = group.length > CANDIDATE_LIMIT;
    const { status, shipment } = decideExactMatch(
      waybill,
      group.slice(0, CANDIDATE_LIMIT),
      truncated
    );
    const reason =
      status === 'MATCHED'
        ? null
        : status === 'AMBIGUOUS'
          ? 'AMBIGUOUS_CANDIDATES'
          : 'NO_CANDIDATE';
    return {
      row_number,
      waybill,
      normalization_version: WAYBILL_NORMALIZATION_VERSION,
      rule: 'PRIMARY_EXACT',
      status,
      reason,
      shipment_id: shipment?.id ?? null,
    };
  });
}

export type StoredMatchResult = {
  status: string;
  normalization_version: number;
  created_by: string;
  created_at: Date;
};

/** D13: the stored results of one statement as the response: counts per status, no line data. */
export function statementMatchView(
  statement: { id: string; carrier_account_id: string },
  rows: StoredMatchResult[]
): StatementWaybillMatch {
  // A staged import has at least one line (IMP-04 CHECK); no stored row means corrupt input.
  if (!rows.length) return corrupt('Kết quả đối soát vận đơn hỏng');
  const counts = Object.fromEntries(MATCH_STATUSES.map((s) => [s, 0])) as Record<
    MatchStatus,
    number
  >;
  for (const r of rows) {
    if (!Object.hasOwn(counts, r.status)) corrupt('Kết quả đối soát vận đơn hỏng');
    counts[r.status as MatchStatus] += 1;
  }
  return {
    import_id: statement.id,
    carrier_account_id: statement.carrier_account_id,
    normalization_version: rows[0].normalization_version,
    line_count: rows.length,
    counts,
    matched_by: rows[0].created_by,
    matched_at: rows[0].created_at.toISOString(),
  };
}
