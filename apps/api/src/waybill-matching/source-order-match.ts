import type { MatchStatus } from './waybill-match';

/** The same characters FEAT-IMP-04 refuses in a statement line's source order id. */
const CONTROL = /[\u0000-\u001f\u007f]/;
const LONE_SURROGATE = /\p{Cs}/u;
/** `shipments.order_code` and `carrier_statement_import_lines.source_order_id` are VARCHAR(128). */
export const SOURCE_ORDER_ID_MAX = 128;

/**
 * FEAT-MAT-02 D2: a source order id is the shop's order code as the carrier reported it. Surrounding
 * whitespace is dropped, as FEAT-IMP-04 does when it stages the line; nothing else is rewritten and
 * case is kept, because order codes are compared exactly. 1–128 code points, no control character
 * and no lone surrogate; anything else is not a source order id at all (null).
 */
export function normalizeSourceOrderId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (value.length === 0 || [...value].length > SOURCE_ORDER_ID_MAX) return null;
  return CONTROL.test(value) || LONE_SURROGATE.test(value) ? null : value;
}

export type MatchRule = 'PRIMARY_EXACT' | 'SECONDARY_EXACT';
/**
 * D4: why a line stays unmatched. NO_CANDIDATE: no shipment fits the rule that decided.
 * AMBIGUOUS_CANDIDATES: two or more fit (or the read was capped). NO_SOURCE_ORDER_ID: the primary
 * rule found nothing and no source order id was given, so the secondary rule could not run.
 */
export type MatchReason = 'NO_CANDIDATE' | 'AMBIGUOUS_CANDIDATES' | 'NO_SOURCE_ORDER_ID';

export type Decision<T> = {
  rule: MatchRule;
  status: MatchStatus;
  reason: MatchReason | null;
  shipment: T | null;
};

/**
 * D3: the secondary exact rule over the candidates the database returned for one shop and carrier
 * account. Only a row whose stored order code is exactly the source order id counts (re-checked
 * here, so a database collation can never widen it). Exactly one is MATCHED; none is NO_CANDIDATE;
 * two or more, or a capped read, is AMBIGUOUS_CANDIDATES and never picks one.
 */
export function decideSourceOrderMatch<T extends { order_code: string }>(
  sourceOrderId: string,
  rows: T[],
  truncated: boolean
): Decision<T> {
  const exact = rows.filter((row) => row.order_code === sourceOrderId);
  const rule = 'SECONDARY_EXACT';
  if (truncated || exact.length > 1)
    return { rule, status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES', shipment: null };
  if (exact.length === 1) return { rule, status: 'MATCHED', reason: null, shipment: exact[0] };
  return { rule, status: 'NO_MATCH', reason: 'NO_CANDIDATE', shipment: null };
}

/**
 * D1: the primary decision stands unless it found nothing. A primary AMBIGUOUS is never resolved by
 * the secondary rule. `secondary` is called only when the primary found nothing and a source order
 * id was given.
 */
export async function withSecondary<T>(
  primary: { status: MatchStatus; shipment: T | null },
  sourceOrderId: string | null,
  secondary: (sourceOrderId: string) => Promise<Decision<T>>
): Promise<Decision<T>> {
  const rule = 'PRIMARY_EXACT';
  if (primary.status === 'MATCHED') return { rule, ...primary, reason: null };
  if (primary.status === 'AMBIGUOUS')
    return { rule, status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES', shipment: null };
  if (sourceOrderId === null)
    return { rule, status: 'NO_MATCH', reason: 'NO_SOURCE_ORDER_ID', shipment: null };
  return secondary(sourceOrderId);
}
