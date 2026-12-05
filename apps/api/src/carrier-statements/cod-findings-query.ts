import { CanonicalApiException } from '../auth/auth.service';
import { COD_OUTCOMES, type CodOutcome } from './cod-check-rules';
import { invalidQuery, paging, splitQuery } from './statement-read-query';

export interface CodFindingsQuery {
  outcome: CodOutcome | null;
  limit: number;
  cursor: string | null;
}

/**
 * D9: `outcome`, `limit` and `cursor`, each at most once, read from the raw request target by the
 * FEAT-IMP-04 A2 reader (unknown or repeated keys are 400 naming only the field).
 */
export function codFindingsQuery(url: string): CodFindingsQuery {
  const q = splitQuery(url, ['outcome', 'limit', 'cursor']);
  const outcome = q.get('outcome') ?? null;
  if (outcome !== null && !COD_OUTCOMES.includes(outcome))
    invalidQuery('outcome', 'INVALID_FORMAT');
  return { outcome: outcome as CodOutcome | null, ...paging(q) };
}

/** D9: the cursor is bound to the listing kind, the shop, the import and the outcome filter. */
export function codFindingsBinding(
  merchantId: string,
  importId: string,
  outcome: CodOutcome | null
): Array<string | null> {
  return ['cod-findings', merchantId.toLowerCase(), importId, outcome];
}

/** D10: the list reads the stored A1 results; an import never checked has none to list. */
export function codCheckNotRun(): never {
  throw new CanonicalApiException(
    409,
    'COD_CHECK_NOT_RUN',
    'Bảng kê chưa được kiểm tra COD, hãy chạy kiểm tra trước'
  );
}
