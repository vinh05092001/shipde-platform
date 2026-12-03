import type { OrderValidationIssue } from '@shipde/contracts';
import { parseManualOrder, type ManualOrderInput } from './order-input';

/** The acknowledgement field of POST /orders/validate (FEAT-SRC-03 D2). */
export const PROHIBITED_GOODS_ACK = 'prohibited_goods_acknowledged';

export type OrderIssue = OrderValidationIssue;

/** Fixed copy per issue code. No message ever carries a submitted value (FEAT-SRC-03 D5). */
export const ISSUE_MESSAGES = {
  REQUIRED: 'Bắt buộc nhập',
  INVALID: 'Giá trị không hợp lệ',
  PROHIBITED_GOODS_ACK_REQUIRED: 'Xác nhận hàng gửi không thuộc danh mục hàng cấm',
  NOT_FOUND: 'Không tồn tại hoặc đã ngừng hoạt động',
  DUPLICATE_ORDER_CODE: 'Mã đơn đã tồn tại trong cửa hàng',
  DIMENSIONS_MISSING: 'Chưa có kích thước; giá theo thể tích chưa tính được',
  CONFIRMATION_REQUIRED: 'Địa chỉ khớp nhiều đơn vị hành chính, cần chọn một',
  NOT_A_CANDIDATE: 'Địa chỉ đã xác nhận không khớp với địa chỉ đã nhập',
  REFERENCE_CHANGED: 'Dữ liệu hành chính đã đổi phiên bản, cần xác nhận lại',
} as const;

export type IssueCode = keyof typeof ISSUE_MESSAGES;

export function issue(field: string, code: IssueCode): OrderIssue {
  return { field, code, message: ISSUE_MESSAGES[code] };
}

/** The local part of a validation: what the body alone decides, before any database read. */
export type LocalChecks = {
  input: ManualOrderInput;
  /** Fields whose value failed to parse; later checks on them are skipped. */
  failed: Set<string>;
  blocking: OrderIssue[];
  warnings: OrderIssue[];
};

/**
 * Checks required values, formats and the prohibited-goods acknowledgement without touching the
 * database. The acknowledgement must be the JSON value `true`; anything else (absent, false, "true")
 * blocks. Missing dimensions do not block: carriers price by volume only when they are given.
 */
export function localChecks(raw: unknown): LocalChecks {
  const isObject = raw !== null && typeof raw === 'object' && !Array.isArray(raw);
  const body = isObject ? new Map(Object.entries(raw)) : null;
  const acknowledged = body?.get(PROHIBITED_GOODS_ACK) === true;
  body?.delete(PROHIBITED_GOODS_ACK);
  const { input, errors } = parseManualOrder(body ? Object.fromEntries(body) : raw);
  // Parser messages vary per field; the response carries the fixed text of each code instead.
  const blocking = errors.map(({ field, code }) =>
    issue(field, code === 'REQUIRED' ? 'REQUIRED' : 'INVALID')
  );
  if (!acknowledged) blocking.push(issue(PROHIBITED_GOODS_ACK, 'PROHIBITED_GOODS_ACK_REQUIRED'));
  const failed = new Set(errors.map((error) => error.field));
  // Independent of any other parcel error: a parcel with no dimension at all always warns (D8).
  const { length_cm, width_cm, height_cm } = input.parcel;
  const warnings =
    length_cm === null && width_cm === null && height_cm === null
      ? [issue('parcels[0]', 'DIMENSIONS_MISSING')]
      : [];
  return { input, failed, blocking, warnings };
}

function compare(a: OrderIssue, b: OrderIssue) {
  if (a.field !== b.field) return a.field < b.field ? -1 : 1;
  return a.code < b.code ? -1 : a.code > b.code ? 1 : 0;
}

/** Same body and same shop state give the same issues in the same order. Duplicates collapse. */
export function validationResult(blocking: OrderIssue[], warnings: OrderIssue[]) {
  const sorted = (list: OrderIssue[]) =>
    [...new Map(list.map((i) => [`${i.field}\u0000${i.code}`, i])).values()].sort(compare);
  return { valid: blocking.length === 0, blocking: sorted(blocking), warnings: sorted(warnings) };
}
