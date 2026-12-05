import type { CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { calendarDate, invalid } from './pickup-request-input';

/** D9: the stored states of a pickup request. */
export const PICKUP_STATUSES = ['REQUESTED', 'HANDED_OVER', 'CANCELLED'] as const;
export type PickupStatus = (typeof PICKUP_STATUSES)[number];
/** D11: page size bounds. */
export const LIST_DEFAULT = 50;
export const LIST_MAX = 100;
const KEYS = new Set(['pickup_date', 'warehouse_id', 'status', 'limit', 'cursor']);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The position after the last request of a page: its window start and id (list order). */
export type ListCursor = { window_start: Date; id: string };
export type ListQuery = {
  pickup_date: string;
  warehouse_id: string | null;
  status: PickupStatus | null;
  limit: number;
  after: ListCursor | null;
};

export function encodeCursor(cursor: ListCursor): string {
  const pair = [cursor.window_start.toISOString(), cursor.id];
  return Buffer.from(JSON.stringify(pair), 'utf8').toString('base64url');
}

/** An opaque cursor this API issued; anything else is null. */
export function decodeCursor(value: string): ListCursor | null {
  try {
    const pair: unknown = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(pair) || pair.length !== 2) return null;
    const [start, id] = pair;
    if (typeof start !== 'string' || !ISO.test(start) || !isUuid(id)) return null;
    const window_start = new Date(start);
    if (window_start.toISOString() !== start) return null;
    return { window_start, id: id.toLowerCase() };
  } catch {
    return null;
  }
}

/**
 * D11: parses the list query. Every bad parameter is collected into one 400; an unknown parameter is
 * reported as `query` without its name, and a repeated one is refused rather than picked.
 */
export function listQuery(raw: unknown): ListQuery {
  const query = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  if (Object.keys(query).some((key) => !KEYS.has(key)))
    fail('query', 'Có tham số không được hỗ trợ', 'UNKNOWN_FIELD');
  const one = (key: string): string | undefined => {
    const value = query[key];
    if (value === undefined) return undefined;
    if (typeof value === 'string') return value;
    fail(key, 'Tham số chỉ được gửi một lần', 'REPEATED');
    return undefined;
  };
  const date = one('pickup_date');
  const pickup_date = calendarDate(date);
  if (!pickup_date && !errors.some((e) => e.field === 'pickup_date'))
    fail('pickup_date', 'Ngày lấy hàng phải có dạng YYYY-MM-DD');
  const warehouse = one('warehouse_id');
  if (warehouse !== undefined && !isUuid(warehouse)) fail('warehouse_id', 'Phải là UUID');
  const status = one('status');
  const statuses: readonly string[] = PICKUP_STATUSES;
  if (status !== undefined && !statuses.includes(status))
    fail('status', 'Chọn REQUESTED, HANDED_OVER hoặc CANCELLED');
  const size = one('limit');
  const limit = size === undefined ? LIST_DEFAULT : /^\d{1,3}$/.test(size) ? Number(size) : 0;
  if (limit < 1 || limit > LIST_MAX) fail('limit', `Chọn từ 1 đến ${LIST_MAX}`);
  const cursor = one('cursor');
  const after = cursor === undefined ? null : decodeCursor(cursor);
  if (cursor !== undefined && !after) fail('cursor', 'Con trỏ trang không hợp lệ');
  if (errors.length || !pickup_date) invalid(errors);
  return {
    pickup_date,
    warehouse_id: warehouse?.toLowerCase() ?? null,
    status: (status as PickupStatus | undefined) ?? null,
    limit,
    after,
  };
}
