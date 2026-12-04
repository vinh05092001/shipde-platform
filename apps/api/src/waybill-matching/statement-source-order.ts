import { CanonicalApiException } from '../auth/auth.service';
import {
  decideSourceOrderMatch,
  normalizeSourceOrderId,
  withSecondary,
  type MatchReason,
  type MatchRule,
} from './source-order-match';
import type { LineResult } from './statement-match-rules';
import { CANDIDATE_LIMIT } from './waybill-match.service';

/** A shipment of the import's account whose order code is one of the looked-up source order ids. */
export type OrderCandidate = {
  id: string;
  order_code: string;
  branch_id: string | null;
  warehouse_id: string | null;
};

export type StatementLineResult = Omit<LineResult, 'rule' | 'reason'> & {
  rule: MatchRule;
  reason: MatchReason | null;
};

/**
 * FEAT-MAT-02 D7: a staged line's source order id, read through the D2 normalizer. FEAT-IMP-04
 * stores it trimmed and checked, so a value the normalizer rejects or rewrites is corrupt data.
 */
export function lineSourceOrderId(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const id = normalizeSourceOrderId(raw);
  if (id === null || id !== raw) {
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Mã đơn nguồn của dòng bảng kê hỏng',
      false
    );
  }
  return id;
}

/** D8: the ids to look up, those of lines whose primary answer is NO_MATCH (D1), each once. */
export function secondaryLookupIds(primary: LineResult[], ids: (string | null)[]): string[] {
  const out = new Set<string>();
  primary.forEach((r, i) => {
    const id = ids[i];
    if (r.status === 'NO_MATCH' && id !== null) out.add(id);
  });
  return [...out];
}

/**
 * D1, D8–D10: each line's final decision. The primary answer stands unless it is NO_MATCH; then the
 * line's source order id decides over the candidates read for it (at most CANDIDATE_LIMIT + 1 per
 * code; more is AMBIGUOUS), or NO_SOURCE_ORDER_ID without one. A secondary hit on a shipment another
 * line already MATCHED by its waybill is AMBIGUOUS and names no shipment (D9). `ids` is aligned with
 * `primary` by index.
 */
export async function decideStatementLines(
  primary: LineResult[],
  ids: (string | null)[],
  candidates: OrderCandidate[]
): Promise<StatementLineResult[]> {
  const claimed = new Set(primary.flatMap((r) => (r.status === 'MATCHED' ? [r.shipment_id] : [])));
  const byCode = new Map<string, OrderCandidate[]>();
  for (const c of candidates) {
    const group = byCode.get(c.order_code);
    if (group) group.push(c);
    else byCode.set(c.order_code, [c]);
  }
  return Promise.all(
    primary.map(async (line, i) => {
      const shipment = line.shipment_id === null ? null : { id: line.shipment_id };
      const decision = await withSecondary(
        { status: line.status, shipment },
        ids[i] ?? null,
        async (sourceOrderId) => {
          const group = byCode.get(sourceOrderId) ?? [];
          const truncated = group.length > CANDIDATE_LIMIT;
          const d = decideSourceOrderMatch(
            sourceOrderId,
            group.slice(0, CANDIDATE_LIMIT),
            truncated
          );
          const hit = d.shipment && { id: d.shipment.id };
          if (hit && claimed.has(hit.id)) {
            return { ...d, status: 'AMBIGUOUS', reason: 'AMBIGUOUS_CANDIDATES', shipment: null };
          }
          return { ...d, shipment: hit };
        }
      );
      return {
        ...line,
        rule: decision.rule,
        status: decision.status,
        reason: decision.reason,
        shipment_id: decision.shipment?.id ?? null,
      };
    })
  );
}
