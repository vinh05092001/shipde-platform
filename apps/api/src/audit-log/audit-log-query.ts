import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';

/** Validated list input. The cursor stays opaque until the authorized shop is known (D4). */
export interface AuditLogQuery {
  limit: number;
  entityType: string | null;
  action: string | null;
  /** Inclusive lower and exclusive upper bound on the recorded time (A2 D9). */
  from: AuditInstant | null;
  to: AuditInstant | null;
  cursor: string | null;
}

/**
 * A validated bound: the text as sent (bound into the cursor) and its UTC instant in microseconds
 * since the epoch. Only the number reaches SQL, so every offset and year the parser accepts works.
 */
export interface AuditInstant {
  text: string;
  micros: bigint;
}

/** Exclusive continuation: the last row's microsecond UTC time and ID. */
export interface AuditLogBoundary {
  time: string;
  id: string;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const ALLOWED = new Set(['limit', 'cursor', 'entity_type', 'action', 'from', 'to']);
/**
 * Shapes of every value merged writers store (D4): resource names are PascalCase, snake_case or
 * lower-case and may be slash paths (`Role`, `carrier_account`, `auth/login`); actions are
 * UPPER_SNAKE or dotted lower-case (`BRANCH_UPDATED`, `carrier.connect.accepted`). Lengths are the
 * column limits (entity_type VARCHAR(64), action VARCHAR(128)).
 */
export const ENTITY_TYPE = {
  shape: /^[A-Za-z][A-Za-z0-9_]*(?:\/[A-Za-z][A-Za-z0-9_]*)*$/,
  max: 64,
};
export const ACTION = { shape: /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/, max: 128 };
const TIME = /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;
/**
 * RFC 3339 date-time: any four-digit year (0000-9999), `Z` or a numeric offset, at most microseconds
 * (the column's precision).
 */
const INSTANT =
  /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.(\d{1,6}))?(?:Z|([+-])(\d\d):(\d\d))$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function invalid(
  field: string,
  code: string,
  message = 'Giá trị không hợp lệ, vui lòng tải lại trang đầu'
): never {
  throw new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số tra cứu nhật ký không hợp lệ',
    false,
    undefined,
    [{ field, code, message }]
  );
}

/**
 * UTC milliseconds of a calendar day at midnight. setUTCFullYear keeps years 0-99 as written
 * (Date.UTC would map 0050 to 1950).
 */
function utcDay(year: number, monthIndex: number, day: number) {
  const date = new Date(0);
  date.setUTCFullYear(year, monthIndex, day);
  return date.getTime();
}

/**
 * Microseconds since the epoch for a real calendar instant, or undefined. Every part is range-checked
 * here because Date normalizes overflow (2026-02-30 becomes 2026-03-02).
 */
export function instantMicros(value: string): bigint | undefined {
  const m = INSTANT.exec(value);
  if (!m) return undefined;
  const [year, month, day, hour, minute, second] = m.slice(1, 7).map(Number);
  const days = new Date(utcDay(year, month, 0)).getUTCDate();
  const offsetHours = m[9] === undefined ? 0 : Number(m[9]);
  const offsetMinutes = m[10] === undefined ? 0 : Number(m[10]);
  if (month < 1 || month > 12 || day < 1 || day > days || hour > 23 || minute > 59)
    return undefined;
  if (second > 59 || offsetHours > 23 || offsetMinutes > 59) return undefined;
  const seconds = utcDay(year, month - 1, day) / 1000 + (hour * 60 + minute) * 60 + second;
  const local = BigInt(seconds) * 1_000_000n;
  const offset = BigInt((offsetHours * 60 + offsetMinutes) * 60) * 1_000_000n;
  return local + BigInt((m[7] ?? '').padEnd(6, '0')) - (m[8] === '-' ? -offset : offset);
}

function instant(raw: Record<string, unknown>, field: string): AuditInstant | null {
  if (!Object.hasOwn(raw, field)) return null;
  const value = raw[field];
  const micros = typeof value === 'string' ? instantMicros(value) : undefined;
  if (micros === undefined) invalid(field, 'INVALID_DATE_TIME', 'Thời điểm không hợp lệ');
  return { text: value as string, micros };
}

/** One optional string filter; repeated parameters arrive as arrays and are rejected. */
function filter(
  raw: Record<string, unknown>,
  field: string,
  rule: { shape: RegExp; max: number }
): string | null {
  if (!Object.hasOwn(raw, field)) return null;
  const value = raw[field];
  if (typeof value !== 'string' || value.length > rule.max || !rule.shape.test(value))
    invalid(field, 'INVALID_FORMAT');
  return value;
}

export function parseAuditLogQuery(raw: Record<string, unknown>): AuditLogQuery {
  for (const key of Object.keys(raw)) if (!ALLOWED.has(key)) invalid(key, 'UNKNOWN_PARAMETER');
  let limit = 25;
  if (Object.hasOwn(raw, 'limit')) {
    const value = raw.limit;
    if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value) || Number(value) > 100)
      invalid('limit', 'OUT_OF_RANGE');
    limit = Number(value);
  }
  let cursor: string | null = null;
  if (Object.hasOwn(raw, 'cursor')) {
    const value = raw.cursor;
    if (typeof value !== 'string' || !value.length || value.length > 512)
      invalid('cursor', 'INVALID_CURSOR');
    cursor = value;
  }
  const entityType = filter(raw, 'entity_type', ENTITY_TYPE);
  const action = filter(raw, 'action', ACTION);
  const from = instant(raw, 'from');
  const to = instant(raw, 'to');
  if (from && to && from.micros >= to.micros)
    invalid('to', 'INVALID_RANGE', 'Thời điểm kết thúc phải sau thời điểm bắt đầu');
  return { limit, entityType, action, from, to, cursor };
}

/** The cursor is bound to the shop, both filters and the range, so it cannot continue another listing. */
function binding(shop: string, query: AuditLogQuery) {
  const { from, to } = query;
  return [shop.toLowerCase(), query.entityType, query.action, from?.text ?? null, to?.text ?? null];
}

export function encodeCursor(shop: string, query: AuditLogQuery, last: AuditLogBoundary) {
  const value = [...binding(shop, query), last.time, last.id.toLowerCase()];
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

export function decodeCursor(shop: string, query: AuditLogQuery): AuditLogBoundary | null {
  if (query.cursor === null) return null;
  const bytes = Buffer.from(query.cursor, 'base64url');
  if (bytes.toString('base64url') !== query.cursor) invalid('cursor', 'INVALID_CURSOR');
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    invalid('cursor', 'INVALID_CURSOR');
  }
  const expected = binding(shop, query);
  if (!Array.isArray(decoded) || decoded.length !== expected.length + 2)
    invalid('cursor', 'INVALID_CURSOR');
  const values = decoded as unknown[];
  if (expected.some((bound, i) => values[i] !== bound)) invalid('cursor', 'INVALID_CURSOR');
  const [time, id] = values.slice(expected.length);
  if (typeof time !== 'string' || !TIME.test(time) || !isUuid(id))
    invalid('cursor', 'INVALID_CURSOR');
  // Round-trip the millisecond part so an impossible date (2026-02-30) is rejected.
  const milliseconds = `${time.slice(0, -4)}Z`;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds)
    invalid('cursor', 'INVALID_CURSOR');
  return { time, id };
}
