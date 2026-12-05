import { createHash } from 'node:crypto';
import type { ShipmentStatusEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

/** D2: the two recipient actions; the migration's type CHECK lists exactly these. */
export const ACTION_TYPES = ['RESCHEDULE', 'DELIVERY_INSTRUCTIONS'] as const;
export type RecipientActionType = (typeof ACTION_TYPES)[number];
/** A1 only records (D1); the migration's status CHECK lists exactly these. */
export const ACTION_STATUSES = ['RECORDED'] as const;
export type RecipientActionStatus = (typeof ACTION_STATUSES)[number];

/** D3: the FEAT-CAR-06 capability that must allow each action (CARRIER-ADAPTER methods). */
export const ACTION_CAPABILITY = {
  RESCHEDULE: 'REDELIVERY',
  DELIVERY_INSTRUCTIONS: 'UPDATE',
} as const satisfies Record<RecipientActionType, string>;

/** D4: a carrier holds the parcel and has not finished with it. */
export const ACTIONABLE_STATUSES: readonly ShipmentStatusEnum[] = [
  'PICKING',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
];
/** D5 limits. */
export const MAX_INSTRUCTIONS = 200;
export const MAX_ACTIONS_PER_LINK = 10;
export const RESCHEDULE_WINDOW_DAYS = 7;
/** Vietnam has no daylight saving time: the local calendar day is UTC+7. */
const VN_OFFSET_MS = 7 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

const KEY = /^[\x21-\x7e]{1,128}$/;
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type RecipientActionCommand =
  | { type: 'RESCHEDULE'; delivery_date: string }
  | { type: 'DELIVERY_INSTRUCTIONS'; instructions: string };

/** A field error naming the field only; the submitted value is never echoed. */
function invalid(field: string, code: string, message: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu chưa hợp lệ',
    false,
    undefined,
    [{ field, code, message }]
  );
}

export function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** D6: 1-128 visible ASCII characters; only its SHA-256 is stored. */
export function idempotencyKeyHash(raw: unknown): string {
  if (raw === undefined) invalid('Idempotency-Key', 'REQUIRED', 'Cần gửi Idempotency-Key');
  if (typeof raw !== 'string' || !KEY.test(raw))
    invalid('Idempotency-Key', 'INVALID', 'Idempotency-Key gồm 1-128 ký tự ASCII nhìn thấy được');
  return sha256(raw);
}

/** A real calendar date: the regex first, then a UTC round trip (rejects 2026-02-30). */
export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const m = DATE.exec(value);
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === value;
}

/** Closed schema per type (D2): any other key, or a wrong type, is a 400. */
export function parseCommand(body: unknown): RecipientActionCommand {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    invalid('body', 'INVALID', 'Nội dung phải là một đối tượng JSON');
  const record = body as Record<string, unknown>;
  const type = Object.hasOwn(record, 'type') ? record.type : undefined;
  if (typeof type !== 'string' || !(ACTION_TYPES as readonly string[]).includes(type))
    invalid('type', 'INVALID', 'Loại yêu cầu không hợp lệ');
  const field = type === 'RESCHEDULE' ? 'delivery_date' : 'instructions';
  if (Object.keys(record).some((key) => key !== 'type' && key !== field))
    invalid('body', 'UNKNOWN_FIELD', 'Nội dung có trường không được hỗ trợ');
  const value = Object.hasOwn(record, field) ? record[field] : undefined;
  if (type === 'RESCHEDULE') {
    if (!isCalendarDate(value)) invalid(field, 'INVALID', 'Ngày giao phải có dạng YYYY-MM-DD');
    return { type, delivery_date: value };
  }
  if (typeof value !== 'string') invalid(field, 'REQUIRED', 'Cần nhập hướng dẫn giao hàng');
  const text = value.normalize('NFC');
  const length = Array.from(text).length;
  if (length > MAX_INSTRUCTIONS) invalid(field, 'TOO_LONG', 'Hướng dẫn tối đa 200 ký tự');
  if (!/\S/u.test(text) || /\p{Cc}/u.test(text))
    invalid(field, 'INVALID', 'Hướng dẫn phải có nội dung, không chứa ký tự điều khiển');
  return { type: 'DELIVERY_INSTRUCTIONS', instructions: text };
}

/** D6: the same key must carry the same command; compared by this hash. */
export function commandFingerprint(command: RecipientActionCommand): string {
  const value = command.type === 'RESCHEDULE' ? command.delivery_date : command.instructions;
  return sha256(JSON.stringify([command.type, value]));
}

function vnDay(at: Date, plusDays: number): string {
  return new Date(at.getTime() + VN_OFFSET_MS + plusDays * DAY_MS).toISOString().slice(0, 10);
}

/** D5: a new date from tomorrow to seven days ahead, Vietnam calendar, database clock. */
export function assertDeliveryWindow(date: string, now: Date): void {
  if (date < vnDay(now, 1) || date > vnDay(now, RESCHEDULE_WINDOW_DAYS))
    invalid('delivery_date', 'OUT_OF_RANGE', 'Chọn ngày giao từ ngày mai đến 7 ngày tới');
}

export type ActionRow = {
  id: string;
  type: string;
  status: string;
  delivery_date: Date | null;
  created_at: Date;
};

/** The response view: no instructions text, link, shipment or shop id (minimum data, as D5 of RECIP-01). */
export function actionView(row: ActionRow) {
  return {
    action_id: row.id,
    type: row.type as RecipientActionType,
    status: row.status as RecipientActionStatus,
    delivery_date: row.delivery_date ? row.delivery_date.toISOString().slice(0, 10) : null,
    created_at: row.created_at.toISOString(),
  };
}
