import { CarrierCodeEnum, ShipmentStatusEnum } from '@prisma/client';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { dayStart } from '../orders/order-list-input';

/** FEAT-SHP-08 D2: page size. */
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;

const KEYS = new Set([
  'limit',
  'cursor',
  'status',
  'carrier_code',
  'created_from',
  'created_to',
  'warehouse_id',
  'q',
]);
const STATUSES = new Set<string>(Object.values(ShipmentStatusEnum));
const CARRIERS = new Set<string>(Object.values(CarrierCodeEnum));
/** LIKE wildcards and its escape character: a search is matched literally or refused (as /orders). */
const LIKE_SPECIAL = /[%_\\]/;
const DAY_MS = 24 * 3600 * 1000;

export type ShipmentListQuery = {
  limit: number;
  cursor: string | null;
  status: ShipmentStatusEnum | null;
  carrier_code: CarrierCodeEnum | null;
  /** The days as sent (bound into the cursor) and their Vietnam-day instants. */
  created_from: string | null;
  created_to: string | null;
  from: Date | null;
  /** Exclusive: the start of the day after `created_to`. */
  before: Date | null;
  warehouse_id: string | null;
  q: string | null;
};

function invalid(errors: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số danh sách vận đơn không hợp lệ',
    false,
    undefined,
    errors
  );
}

/**
 * D2/D3: every value is type-checked first (a repeated key arrives as an array) and all problems are
 * reported in one 400. Submitted values are never echoed back.
 */
export function parseShipmentListQuery(raw: Record<string, unknown>): ShipmentListQuery {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, code: string, message: string) =>
    errors.push({ field, code, message });
  for (const key of Object.keys(raw))
    if (!KEYS.has(key)) fail(key, 'UNKNOWN_PARAMETER', 'Tham số không được hỗ trợ');
  const text = (key: string) => {
    const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
    if (value === undefined) return null;
    if (typeof value === 'string' && value.trim() !== '') return value;
    fail(key, 'INVALID', 'Giá trị không hợp lệ');
    return null;
  };

  let limit = DEFAULT_LIMIT;
  const rawLimit = text('limit');
  if (rawLimit !== null) {
    if (/^[1-9]\d{0,2}$/.test(rawLimit) && Number(rawLimit) <= MAX_LIMIT) limit = Number(rawLimit);
    else fail('limit', 'OUT_OF_RANGE', `Phải là số nguyên từ 1 đến ${MAX_LIMIT}`);
  }

  const cursor = text('cursor');
  if (cursor !== null && cursor.length > 512)
    fail('cursor', 'INVALID_CURSOR', 'Vui lòng tải lại trang đầu');

  const status = text('status');
  if (status !== null && !STATUSES.has(status))
    fail('status', 'INVALID', 'Trạng thái không hợp lệ');
  const carrier = text('carrier_code');
  if (carrier !== null && !CARRIERS.has(carrier))
    fail('carrier_code', 'INVALID', 'Hãng vận chuyển không hợp lệ');

  const warehouse = text('warehouse_id');
  if (warehouse !== null && !isUuid(warehouse)) fail('warehouse_id', 'INVALID', 'Kho không hợp lệ');

  const q = text('q')?.trim().normalize('NFC') ?? null;
  if (q !== null && ([...q].length < 3 || [...q].length > 64))
    fail('q', 'INVALID', 'Từ 3 đến 64 ký tự');
  else if (q !== null && LIKE_SPECIAL.test(q))
    fail('q', 'INVALID', 'Không dùng ký tự %, _ hoặc \\');

  const fromText = text('created_from');
  const toText = text('created_to');
  const from = fromText === null ? null : dayStart(fromText);
  const to = toText === null ? null : dayStart(toText);
  if (from === null && fromText !== null)
    fail('created_from', 'INVALID', 'Phải là ngày YYYY-MM-DD');
  if (to === null && toText !== null) fail('created_to', 'INVALID', 'Phải là ngày YYYY-MM-DD');
  if (from !== null && to !== null && from > to)
    fail('created_to', 'INVALID_RANGE', 'Phải từ created_from trở đi');

  if (errors.length) invalid(errors);
  return {
    limit,
    cursor,
    status: status as ShipmentStatusEnum | null,
    carrier_code: carrier as CarrierCodeEnum | null,
    created_from: fromText,
    created_to: toText,
    from: from === null ? null : new Date(from),
    before: to === null ? null : new Date(to + DAY_MS),
    warehouse_id: warehouse?.toLowerCase() ?? null,
    q,
  };
}

/** D2: a cursor continues only the listing it came from: same shop and same filters. */
function binding(shop: string, query: ShipmentListQuery) {
  return [
    shop.toLowerCase(),
    query.status,
    query.carrier_code,
    query.created_from,
    query.created_to,
    query.warehouse_id,
    query.q,
  ];
}

export function encodeShipmentCursor(shop: string, query: ShipmentListQuery, lastId: string) {
  return Buffer.from(JSON.stringify([...binding(shop, query), lastId])).toString('base64url');
}

/** The last row id of the previous page, or null on the first page; anything else is a 400. */
export function decodeShipmentCursor(shop: string, query: ShipmentListQuery): string | null {
  if (query.cursor === null) return null;
  const refuse = () =>
    invalid([{ field: 'cursor', code: 'INVALID_CURSOR', message: 'Vui lòng tải lại trang đầu' }]);
  const bytes = Buffer.from(query.cursor, 'base64url');
  if (bytes.toString('base64url') !== query.cursor) refuse();
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    refuse();
  }
  const expected = binding(shop, query);
  if (!Array.isArray(decoded) || decoded.length !== expected.length + 1) refuse();
  const values = decoded as unknown[];
  if (expected.some((bound, i) => values[i] !== bound)) refuse();
  const id = values[expected.length];
  if (!isUuid(id)) refuse();
  return (id as string).toLowerCase();
}
