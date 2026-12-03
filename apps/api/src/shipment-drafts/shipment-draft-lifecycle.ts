import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { historyPage } from './shipment-draft-history';

export type DraftListQuery = { source_order_id?: unknown; page?: unknown; page_size?: unknown };
const VERSION_MAX = 2_147_483_647;

function invalid(message: string, fields: CanonicalFieldError[]) {
  return new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, 'FIX_FIELDS', fields);
}

/**
 * Parses POST /shipment-drafts/{id}/discard: exactly `{ "version": n }`, the version the operator
 * saw (D12). Unknown fields are refused; no submitted value is echoed.
 */
export function discardInput(raw: unknown): { version: number } {
  const fields: CanonicalFieldError[] = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw invalid('Thông tin hủy bản nháp chưa hợp lệ', [
      { field: 'body', code: 'INVALID', message: 'Phải là một đối tượng JSON' },
    ]);
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body).filter((k) => k !== 'version'))
    fields.push({ field: key, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ' });
  const version = body.version;
  const valid =
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    version <= VERSION_MAX;
  if (!valid)
    fields.push({
      field: 'version',
      code: Object.hasOwn(body, 'version') ? 'INVALID' : 'REQUIRED',
      message: `Phải là số nguyên từ 1 đến ${VERSION_MAX}`,
    });
  if (fields.length) throw invalid('Thông tin hủy bản nháp chưa hợp lệ', fields);
  return { version: version as number };
}

/**
 * Reads GET /shipment-drafts: the required `source_order_id` and the history paging rules (D11),
 * every invalid parameter in one 400.
 */
export function draftListQuery(query: DraftListQuery) {
  const fields: CanonicalFieldError[] = [];
  const raw = query.source_order_id;
  const source_order_id = isUuid(raw) ? raw.toLowerCase() : '';
  if (!source_order_id)
    fields.push({
      field: 'source_order_id',
      code: raw === undefined ? 'REQUIRED' : 'INVALID',
      message: 'Phải là UUID của đơn hàng',
    });
  let paging = { page: 1, page_size: 50 };
  try {
    paging = historyPage(query.page, query.page_size);
  } catch (error) {
    if (!(error instanceof CanonicalApiException)) throw error;
    fields.push(...(error.fields ?? []));
  }
  if (fields.length) throw invalid('Tham số danh sách bản nháp không hợp lệ', fields);
  return { source_order_id, ...paging };
}
