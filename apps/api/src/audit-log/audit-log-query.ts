import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';

/** Validated list input. The cursor stays opaque until the authorized shop is known (D4). */
export interface AuditLogQuery {
  limit: number;
  entityType: string | null;
  action: string | null;
  cursor: string | null;
}

/** Exclusive continuation: the last row's microsecond UTC time and ID. */
export interface AuditLogBoundary {
  time: string;
  id: string;
}

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const ALLOWED = new Set(['limit', 'cursor', 'entity_type', 'action']);
/**
 * Shapes of every value merged writers store (D4): resource names are PascalCase, snake_case or
 * lower-case and may be slash paths (`Role`, `carrier_account`, `auth/login`); actions are
 * UPPER_SNAKE or dotted lower-case (`BRANCH_UPDATED`, `carrier.connect.accepted`). Lengths are the
 * column limits (entity_type VARCHAR(64), action VARCHAR(128)).
 */
const ENTITY_TYPE = { shape: /^[A-Za-z][A-Za-z0-9_]*(?:\/[A-Za-z][A-Za-z0-9_]*)*$/, max: 64 };
const ACTION = { shape: /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)*$/, max: 128 };
const TIME = /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && value.length === 36 && UUID.test(value);
}

function invalid(field: string, code: string): never {
  throw new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số tra cứu nhật ký không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Giá trị không hợp lệ, vui lòng tải lại trang đầu' }]
  );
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
  return {
    limit,
    entityType: filter(raw, 'entity_type', ENTITY_TYPE),
    action: filter(raw, 'action', ACTION),
    cursor,
  };
}

/** The cursor is bound to the shop and both filters, so it cannot continue another listing. */
function binding(shop: string, query: AuditLogQuery) {
  return [shop.toLowerCase(), query.entityType, query.action];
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
  if (!Array.isArray(decoded) || decoded.length !== 5) invalid('cursor', 'INVALID_CURSOR');
  const [boundShop, entityType, action, time, id] = decoded as unknown[];
  const expected = binding(shop, query);
  if (boundShop !== expected[0] || entityType !== expected[1] || action !== expected[2])
    invalid('cursor', 'INVALID_CURSOR');
  if (typeof time !== 'string' || !TIME.test(time) || !isUuid(id))
    invalid('cursor', 'INVALID_CURSOR');
  // Round-trip the millisecond part so an impossible date (2026-02-30) is rejected.
  const milliseconds = `${time.slice(0, -4)}Z`;
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds)
    invalid('cursor', 'INVALID_CURSOR');
  return { time, id };
}
