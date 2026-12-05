import { CanonicalApiException } from '../auth/auth.service';
import { BATCH_REF } from '../bank-allocations/allocation-input';
import { UUID } from '../bank-statements/bank-statement-input';

/** D12: the links of one bank statement import, or of one batch (carrier account + reference). */
export type MatchListQuery =
  | { side: 'import'; import_id: string }
  | { side: 'batch'; carrier_account_id: string; batch_ref: string };

/** D12/D14: every way an import or a link is not found is one identical 404 naming the field. */
export function matchNotFound(field: 'import_id' | 'match_id'): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy', false, undefined, [
    { field, code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
}

const KEYS = new Set(['import_id', 'carrier_account_id', 'batch_ref']);

function invalid(field: string, code: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Cần chọn một sao kê ngân hàng hoặc một bảng kê',
    false,
    undefined,
    [{ field, code, message: 'Cần import_id, hoặc carrier_account_id cùng batch_ref' }]
  );
}

/**
 * Strict query for `GET /api/v1/bank-reference-matches`: exactly one selector, each key once,
 * closed keys. Field errors name the field and a code, never the submitted value. A malformed
 * import id is the identical 404 of an unknown one (D12), so only its presence is checked here.
 */
export function matchListQuery(query: Record<string, unknown>): MatchListQuery {
  const keys = Object.keys(query);
  if (keys.some((k) => !KEYS.has(k))) invalid('query', 'UNKNOWN_FIELD');
  for (const key of keys) {
    if (typeof query[key] !== 'string') invalid(key, 'INVALID_FORMAT');
  }
  const {
    import_id: importId,
    carrier_account_id: account,
    batch_ref: ref,
  } = query as Record<string, string | undefined>;
  if (importId !== undefined) {
    if (account !== undefined || ref !== undefined) invalid('query', 'ONE_SELECTOR');
    return { side: 'import', import_id: importId };
  }
  if (account === undefined && ref === undefined) invalid('query', 'REQUIRED');
  if (account === undefined) invalid('carrier_account_id', 'REQUIRED');
  if (!UUID.test(account)) invalid('carrier_account_id', 'INVALID_FORMAT');
  if (ref === undefined) invalid('batch_ref', 'REQUIRED');
  if (!BATCH_REF.test(ref)) invalid('batch_ref', 'INVALID_FORMAT');
  return { side: 'batch', carrier_account_id: account.toLowerCase(), batch_ref: ref };
}
