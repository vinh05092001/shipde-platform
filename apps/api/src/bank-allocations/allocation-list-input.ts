import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from '../bank-statements/bank-statement-input';
import { BATCH_REF } from './allocation-input';

/** D11: one side of the many-to-many: a bank line, or a batch (carrier account + reference). */
export type AllocationListQuery =
  | { side: 'line'; bank_line_id: string }
  | { side: 'batch'; carrier_account_id: string; batch_ref: string };

const KEYS = new Set(['bank_line_id', 'carrier_account_id', 'batch_ref']);

function invalid(field: string, code: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Cần chọn một giao dịch ngân hàng hoặc một bảng kê',
    false,
    undefined,
    [{ field, code, message: 'Cần bank_line_id, hoặc carrier_account_id cùng batch_ref' }]
  );
}

/**
 * Strict query for `GET /api/v1/bank-allocations`: exactly one selector, each key once, closed keys.
 * Field errors name the field and a code, never the submitted value.
 */
export function allocationListQuery(query: Record<string, unknown>): AllocationListQuery {
  const keys = Object.keys(query);
  if (keys.some((k) => !KEYS.has(k))) invalid('query', 'UNKNOWN_FIELD');
  for (const key of keys) {
    if (typeof query[key] !== 'string') invalid(key, 'INVALID_FORMAT');
  }
  const {
    bank_line_id: line,
    carrier_account_id: account,
    batch_ref: ref,
  } = query as Record<string, string | undefined>;
  if (line !== undefined) {
    if (account !== undefined || ref !== undefined) invalid('query', 'ONE_SELECTOR');
    if (!UUID.test(line)) invalid('bank_line_id', 'INVALID_FORMAT');
    return { side: 'line', bank_line_id: line.toLowerCase() };
  }
  if (account === undefined && ref === undefined) invalid('query', 'REQUIRED');
  if (account === undefined) invalid('carrier_account_id', 'REQUIRED');
  if (!UUID.test(account)) invalid('carrier_account_id', 'INVALID_FORMAT');
  if (ref === undefined) invalid('batch_ref', 'REQUIRED');
  if (!BATCH_REF.test(ref)) invalid('batch_ref', 'INVALID_FORMAT');
  return { side: 'batch', carrier_account_id: account.toLowerCase(), batch_ref: ref };
}
