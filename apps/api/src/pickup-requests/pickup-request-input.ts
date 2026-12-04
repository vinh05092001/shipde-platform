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
export function calendarDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = DATE.exec(value);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.toISOString().slice(0, 10) === value ? value : null;
}

export type PickupDraft = {
  idempotency_key: string;
  shipment_ids: string[];
  pickup_date: string | null;
  shift: Shift | null;
  errors: CanonicalFieldError[];
};

/**
 * Parses POST /pickup-requests and its Idempotency-Key without throwing: every structural error is
 * collected, and the caller adds the clock rule before refusing, so one 400 lists every field. Ids
 * keep the submitted order (field errors name their index) and are lower-cased; a repeat is an error.
 */
export function pickupDraft(raw: unknown, key: unknown): PickupDraft {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  const idempotency_key = typeof key === 'string' ? key : '';
  const length = [...idempotency_key].length;
  if (!idempotency_key.trim() || length < 16 || length > 128)
    fail('Idempotency-Key', 'Cần khóa từ 16 đến 128 ký tự');
  const draft = { idempotency_key, shipment_ids: [] as string[], errors };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('body', 'Phải là một đối tượng JSON');
    return { ...draft, pickup_date: null, shift: null };
  }
  const body = raw as Record<string, unknown>;
  // The unknown key is never echoed: a client may have mapped personal data into a property name.
  if (Object.keys(body).some((k) => !KEYS.has(k)))
    fail('body', 'Có trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const list = body.shipment_ids;
  if (!Array.isArray(list) || list.length < 1 || list.length > MAX_SHIPMENTS) {
    fail('shipment_ids', `Chọn từ 1 đến ${MAX_SHIPMENTS} vận đơn`);
  } else {
    list.forEach((id: unknown, i) => {
      if (!isUuid(id)) return void fail(`shipment_ids[${i}]`, 'Phải là UUID');
      const lower = id.toLowerCase();
      if (draft.shipment_ids.includes(lower))
        return void fail(`shipment_ids[${i}]`, 'Vận đơn bị lặp', 'DUPLICATE');
      draft.shipment_ids.push(lower);
    });
  }
  const pickup_date = calendarDate(body.pickup_date);
  if (!pickup_date) fail('pickup_date', 'Ngày lấy hàng phải có dạng YYYY-MM-DD');
  const shift =
    typeof body.shift === 'string' && Object.hasOwn(SHIFTS, body.shift)
      ? (body.shift as Shift)
      : null;
  if (!shift) fail('shift', 'Chọn MORNING, AFTERNOON hoặc EVENING');
  return { ...draft, pickup_date, shift };
}

/** A draft without errors as the validated command; with errors, null. */
export function draftInput(draft: PickupDraft): PickupInput | null {
  const { shipment_ids, pickup_date, shift } = draft;
  return draft.errors.length || !pickup_date || !shift
    ? null
    : { shipment_ids, pickup_date, shift };
}

/** The identity of a request for the Idempotency-Key: the shipment set, date and shift. */
export function requestIdentity(input: PickupInput): string {
  const { pickup_date, shift } = input;
  return JSON.stringify({ shipment_ids: [...input.shipment_ids].sort(), pickup_date, shift });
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
 * is the database clock. Returns the refused fields, so they join any other field errors. The date
 * range needs no shift; the shift window is checked only when the shift is valid (null skips it).
 */
export function bookableErrors(
  pickup_date: string,
  shift: Shift | null,
  now: Date
): CanonicalFieldError[] {
  const local = (ms: number) => new Date(ms + VN_OFFSET_MS).toISOString().slice(0, 10);
  const today = local(now.getTime());
  const last = local(now.getTime() + (BOOKING_DAYS - 1) * DAY_MS);
  if (pickup_date < today || pickup_date > last)
    return [
      { field: 'pickup_date', code: 'OUT_OF_RANGE', message: `Chọn ngày từ ${today} đến ${last}` },
    ];
  if (shift && pickupWindow(pickup_date, shift).window_end.getTime() <= now.getTime())
    return [{ field: 'shift', code: 'WINDOW_PASSED', message: 'Ca lấy hàng này đã kết thúc' }];
  return [];
}
