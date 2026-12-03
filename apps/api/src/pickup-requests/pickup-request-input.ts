import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

/** D3: fixed shop-local shifts (hours, Asia/Ho_Chi_Minh). The carrier's own shift ids map later. */
export const SHIFTS = {
  MORNING: [8, 12],
  AFTERNOON: [13, 17],
  EVENING: [18, 21],
} as const;
export type Shift = keyof typeof SHIFTS;

/** Vietnam has one offset (UTC+7) and no daylight saving. */
const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
/** D3: a pickup can be booked for today and the next six days. */
export const BOOKING_DAYS = 7;
/** D4: one request holds 1..100 shipments. */
export const MAX_SHIPMENTS = 100;
const KEYS = new Set(['shipment_ids', 'pickup_date', 'shift']);
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type PickupInput = { shipment_ids: string[]; pickup_date: string; shift: Shift };

export function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu lấy hàng chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

/** A real calendar date: `2026-02-30` does not survive the round trip and is rejected. */
function calendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = DATE.exec(value);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value ? value : null;
}

/**
 * Parses POST /pickup-requests. Every invalid field is reported together. Shipment ids keep the
 * submitted order (field errors name their index) and are lower-cased; a repeated id is an error.
 */
export function pickupInput(raw: unknown): PickupInput {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    invalid([{ field: 'body', code: 'INVALID', message: 'Phải là một đối tượng JSON' }]);
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body).filter((k) => !KEYS.has(k)))
    fail(key, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const shipment_ids: string[] = [];
  const list = body.shipment_ids;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_SHIPMENTS) {
    fail('shipment_ids', `Chọn từ 1 đến ${MAX_SHIPMENTS} vận đơn`);
  } else {
    list.forEach((id: unknown, i) => {
      if (!isUuid(id)) return void fail(`shipment_ids[${i}]`, 'Phải là UUID');
      const lower = id.toLowerCase();
      if (shipment_ids.includes(lower))
        return void fail(`shipment_ids[${i}]`, 'Vận đơn bị lặp', 'DUPLICATE');
      shipment_ids.push(lower);
    });
  }
  const pickup_date = calendarDate(body.pickup_date);
  if (!pickup_date) fail('pickup_date', 'Ngày lấy hàng phải có dạng YYYY-MM-DD');
  const shift =
    typeof body.shift === 'string' && Object.hasOwn(SHIFTS, body.shift)
      ? (body.shift as Shift)
      : null;
  if (!shift) fail('shift', 'Chọn MORNING, AFTERNOON hoặc EVENING');
  if (errors.length || !pickup_date || !shift) invalid(errors);
  return { shipment_ids, pickup_date, shift };
}

/** The identity of a request for the Idempotency-Key: the shipment set, date and shift. */
export function requestIdentity(input: PickupInput): string {
  const { pickup_date, shift } = input;
  return JSON.stringify({ shipment_ids: [...input.shipment_ids].sort(), pickup_date, shift });
}

export function pickupKey(key: unknown): string {
  if (typeof key === 'string' && key.trim() && [...key].length >= 16 && [...key].length <= 128)
    return key;
  invalid([{ field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' }]);
}

/** The shift's window as instants: local hours on the pickup date, shifted to UTC. */
export function pickupWindow(pickup_date: string, shift: Shift) {
  const midnight = Date.parse(`${pickup_date}T00:00:00Z`) - VN_OFFSET_MS;
  const [from, to] = SHIFTS[shift];
  return {
    window_start: new Date(midnight + from * 3_600_000),
    window_end: new Date(midnight + to * 3_600_000),
  };
}

/**
 * D3: the date lies between today and today + 6 in Vietnam, and the shift has not ended yet. `now`
 * is the database clock, read in the same snapshot as the shipments.
 */
export function assertBookable(input: PickupInput, now: Date) {
  const local = (ms: number) => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
  const today = local(now.getTime());
  const last = local(now.getTime() + (BOOKING_DAYS - 1) * DAY_MS);
  if (input.pickup_date < today || input.pickup_date > last)
    invalid([
      {
        field: 'pickup_date',
        code: 'OUT_OF_RANGE',
        message: `Chọn ngày từ ${today} đến ${last}`,
      },
    ]);
  if (pickupWindow(input.pickup_date, input.shift).window_end.getTime() <= now.getTime())
    invalid([{ field: 'shift', code: 'WINDOW_PASSED', message: 'Ca lấy hàng này đã kết thúc' }]);
}
