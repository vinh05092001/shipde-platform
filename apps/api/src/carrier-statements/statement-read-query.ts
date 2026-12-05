import { CanonicalApiException } from '../auth/auth.service';
import { UUID } from './statement-input';
import { strictJson } from './strict-json';

/** D15: page size default and maximum. */
export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;
const LIMIT = /^[1-9]\d{0,2}$/;
const CURSOR = /^[A-Za-z0-9_-]{1,512}$/;
/** The batch reference shape A1 stores (statement-lines.ts CODE). */
const BATCH_REF = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,63}$/;
/** Issue codes A1 writes are UPPER_SNAKE (INVALID_AMOUNT, DATA_INCOMPLETE, ...). */
const ISSUE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const LINE_STATUSES = new Set(['VALID', 'WARNING', 'ERROR']);
const MAX_KEY = 2_147_483_647;

type Field = { field: string; code: string; message: string };

export function invalidQuery(field: string, code: string): never {
  const fields: Field[] = [{ field, code, message: 'Tham số không hợp lệ, hãy tải lại trang đầu' }];
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số tra cứu bảng kê không hợp lệ',
    false,
    undefined,
    fields
  );
}

function decode(part: string): string | null {
  try {
    return decodeURIComponent(part.replace(/\+/g, ' '));
  } catch {
    return null;
  }
}

/**
 * D14: the query string is split by hand from the raw request target, so no parser key cap, no
 * array or bracket syntax and no silent drop can hide a repeated or unknown key. Empty `&` segments
 * are skipped; a key without `=` has the empty value. Unknown keys are reported without their name
 * (it is client text), a repeated key by its allowed name.
 */
export function splitQuery(url: string, allowed: readonly string[]): Map<string, string> {
  const start = url.indexOf('?');
  const out = new Map<string, string>();
  if (start < 0) return out;
  const hash = url.indexOf('#', start);
  const query = url.slice(start + 1, hash < 0 ? undefined : hash);
  for (const segment of query.split('&')) {
    if (!segment) continue;
    const eq = segment.indexOf('=');
    const key = decode(eq < 0 ? segment : segment.slice(0, eq));
    const value = decode(eq < 0 ? '' : segment.slice(eq + 1));
    if (key === null || value === null) invalidQuery('query', 'INVALID_ENCODING');
    if (!allowed.includes(key)) invalidQuery('query', 'UNKNOWN_PARAMETER');
    if (out.has(key)) invalidQuery(key, 'DUPLICATE_PARAMETER');
    out.set(key, value);
  }
  return out;
}

/** D15 `limit` (1..100, default 50) and `cursor` shape; also used by the FEAT-IMP-05 A2 reads. */
export function paging(q: Map<string, string>) {
  let limit = DEFAULT_LIMIT;
  const rawLimit = q.get('limit');
  if (rawLimit !== undefined) {
    if (!LIMIT.test(rawLimit) || Number(rawLimit) > MAX_LIMIT)
      invalidQuery('limit', 'OUT_OF_RANGE');
    limit = Number(rawLimit);
  }
  const cursor = q.get('cursor') ?? null;
  if (cursor !== null && !CURSOR.test(cursor)) invalidQuery('cursor', 'INVALID_CURSOR');
  return { limit, cursor };
}

function optional(q: Map<string, string>, key: string, ok: (v: string) => boolean) {
  const value = q.get(key);
  if (value === undefined) return null;
  if (!ok(value)) invalidQuery(key, 'INVALID_FORMAT');
  return value;
}

export interface ImportListQuery {
  accountId: string;
  limit: number;
  cursor: string | null;
}

/** `GET /imports`: carrier_account_id is required (the list is per account). */
export function importListQuery(url: string): ImportListQuery {
  const q = splitQuery(url, ['carrier_account_id', 'limit', 'cursor']);
  const account = q.get('carrier_account_id');
  if (account === undefined) invalidQuery('carrier_account_id', 'REQUIRED');
  if (!UUID.test(account)) invalidQuery('carrier_account_id', 'INVALID_FORMAT');
  return { accountId: account.toLowerCase(), ...paging(q) };
}

/** `GET /imports/:id` takes no query parameter at all. */
export function importReadQuery(url: string): void {
  splitQuery(url, []);
}

export interface LineListQuery {
  status: string | null;
  batchRef: string | null;
  issueCode: string | null;
  limit: number;
  cursor: string | null;
}

export function lineListQuery(url: string): LineListQuery {
  const q = splitQuery(url, ['status', 'batch_ref', 'issue_code', 'limit', 'cursor']);
  return {
    status: optional(q, 'status', (v) => LINE_STATUSES.has(v)),
    batchRef: optional(q, 'batch_ref', (v) => BATCH_REF.test(v)),
    issueCode: optional(q, 'issue_code', (v) => ISSUE_CODE.test(v)),
    ...paging(q),
  };
}

/**
 * D16: an opaque continuation bound to the listing (kind, shop, account or import, filters). The
 * last key is exclusive: a revision for imports (newest first), a row number for lines.
 */
export function encodeCursor(binding: Array<string | null>, last: number): string {
  return Buffer.from(JSON.stringify([...binding, last])).toString('base64url');
}

/**
 * Strict (D16): the text goes through the module's one strict JSON reader (`strictJson`: a number
 * only as a plain safe-integer literal, no duplicate key), then must be exactly the listing's
 * array and re-encode to the very same base64url text, so no fraction, exponent, whitespace,
 * escape or other spelling of a cursor is ever continued.
 */
export function decodeCursor(cursor: string | null, binding: Array<string | null>): number | null {
  if (cursor === null) return null;
  let value: unknown;
  try {
    value = strictJson(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    invalidQuery('cursor', 'INVALID_CURSOR');
  }
  if (!Array.isArray(value) || value.length !== binding.length + 1) {
    invalidQuery('cursor', 'INVALID_CURSOR');
  }
  const items = value as unknown[];
  if (binding.some((b, i) => items[i] !== b)) invalidQuery('cursor', 'INVALID_CURSOR');
  const last = items[binding.length];
  if (typeof last !== 'number' || !Number.isInteger(last) || last < 1 || last > MAX_KEY) {
    invalidQuery('cursor', 'INVALID_CURSOR');
  }
  if (encodeCursor(binding, last) !== cursor) invalidQuery('cursor', 'INVALID_CURSOR');
  return last;
}
