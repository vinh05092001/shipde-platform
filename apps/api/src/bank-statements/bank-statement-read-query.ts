import { invalidQuery, paging, splitQuery } from '../carrier-statements/statement-read-query';

/** Issue codes A1 writes are UPPER_SNAKE (INVALID_AMOUNT, DUPLICATE_TRANSACTION, ...). */
const ISSUE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;
const LINE_STATUSES = new Set(['VALID', 'WARNING', 'ERROR']);
/** Exact upper case, as A1 stores the direction. */
const DIRECTIONS = new Set(['CREDIT', 'DEBIT']);

export interface ImportListQuery {
  limit: number;
  cursor: string | null;
}

/** D14: `GET /imports` takes only `limit` and `cursor`. */
export function importListQuery(url: string): ImportListQuery {
  return paging(splitQuery(url, ['limit', 'cursor']));
}

/** D14: `GET /imports/:id` takes no query parameter at all. */
export function importReadQuery(url: string): void {
  splitQuery(url, []);
}

export interface LineListQuery extends ImportListQuery {
  status: string | null;
  direction: string | null;
  issueCode: string | null;
}

function optional(q: Map<string, string>, key: string, ok: (v: string) => boolean) {
  const value = q.get(key);
  if (value === undefined) return null;
  if (!ok(value)) invalidQuery(key, 'INVALID_FORMAT');
  return value;
}

/** D14: line filters combine with AND; every key at most once, no other key. */
export function lineListQuery(url: string): LineListQuery {
  const q = splitQuery(url, ['status', 'direction', 'issue_code', 'limit', 'cursor']);
  return {
    status: optional(q, 'status', (v) => LINE_STATUSES.has(v)),
    direction: optional(q, 'direction', (v) => DIRECTIONS.has(v)),
    issueCode: optional(q, 'issue_code', (v) => ISSUE_CODE.test(v)),
    ...paging(q),
  };
}
