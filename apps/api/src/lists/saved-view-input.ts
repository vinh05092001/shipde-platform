import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { parseListQuery } from './list-query';
import type { SavedViewList } from './saved-view.policies';

/** FEAT-COM-02 D15: a view name holds 1-80 Unicode code points, as the database CHECK counts them. */
export const MAX_VIEW_NAME = 80;
const BODY_KEYS = new Set(['name', 'query', 'columns']);

export interface SavedViewInput {
  name: string;
  query: Record<string, string>;
  columns: string[];
}

// Field errors use the server's own strings only: submitted keys and values are never echoed.
function fieldError(field: string, code: string, message: string): CanonicalFieldError {
  return { field, code, message };
}

function rejected(message: string, fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, undefined, fields);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function checkName(raw: unknown, errors: CanonicalFieldError[]): string {
  const name = typeof raw === 'string' ? raw.normalize('NFC') : '';
  const length = [...name].length;
  // Type-checked first; control characters and lone surrogates are never stored.
  if (
    length < 1 ||
    length > MAX_VIEW_NAME ||
    /^\s|\s$/u.test(name) ||
    /[\p{Cc}\p{Cs}]/u.test(name)
  ) {
    errors.push(
      fieldError(
        'name',
        'INVALID',
        `Tên có từ 1 đến ${MAX_VIEW_NAME} ký tự, không có khoảng trắng đầu cuối`
      )
    );
  }
  return name;
}

/**
 * Keeps only the list's own parameters as strings, then reuses the list route's parser, so a saved
 * query is accepted or rejected exactly as the list itself would treat it (D15).
 */
function checkQuery(raw: unknown, list: SavedViewList, errors: CanonicalFieldError[]) {
  const query: Record<string, string> = {};
  if (!isObject(raw)) {
    errors.push(fieldError('query', 'INVALID', 'Bộ lọc phải là một đối tượng'));
    return query;
  }
  const known = new Set([
    'page',
    'limit',
    'sort',
    ...Object.keys(list.policy.filters),
    ...(list.extraQueryKeys ?? []),
  ]);
  let unknownKey = false;
  for (const [key, value] of Object.entries(raw)) {
    if (!known.has(key)) unknownKey = true;
    else if (typeof value !== 'string')
      errors.push(fieldError(`query.${key}`, 'INVALID', 'Giá trị phải là chuỗi'));
    else query[key] = value;
  }
  if (unknownKey) errors.push(fieldError('query', 'UNKNOWN_FIELD', 'Tham số không được hỗ trợ'));
  try {
    if (list.validateQuery) list.validateQuery(query);
    else parseListQuery(query, list.policy);
  } catch (err) {
    if (!(err instanceof CanonicalApiException)) throw err;
    // Every field here is a known parameter name: unknown keys never reached the parser.
    for (const f of err.fields ?? [])
      errors.push(fieldError(`query.${f.field}`, f.code, f.message));
  }
  return query;
}

function checkColumns(raw: unknown, list: SavedViewList, errors: CanonicalFieldError[]) {
  const max = list.columns.length;
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) {
    errors.push(fieldError('columns', 'INVALID', `Chọn từ 1 đến ${max} cột`));
    return [];
  }
  const seen = new Set<string>();
  for (const column of raw) {
    if (typeof column !== 'string' || !list.columns.includes(column)) {
      errors.push(fieldError('columns', 'UNKNOWN_COLUMN', 'Cột không được hỗ trợ'));
      return [];
    }
    if (seen.has(column)) {
      errors.push(fieldError('columns', 'DUPLICATE', 'Mỗi cột chỉ được chọn một lần'));
      return [];
    }
    seen.add(column);
  }
  return [...seen];
}

/** Strict create body: exactly name, query and columns, each checked against the list (D15). */
export function savedViewInput(body: unknown, list: SavedViewList): SavedViewInput {
  if (!isObject(body))
    rejected('Chế độ xem không hợp lệ', [
      fieldError('body', 'INVALID', 'Nội dung phải là một đối tượng JSON'),
    ]);
  const errors: CanonicalFieldError[] = [];
  if (Object.keys(body).some((key) => !BODY_KEYS.has(key)))
    errors.push(fieldError('body', 'UNKNOWN_FIELD', 'Chỉ gửi name, query và columns'));
  const name = checkName(body.name, errors);
  const query = checkQuery(body.query, list, errors);
  const columns = checkColumns(body.columns, list, errors);
  if (errors.length > 0) rejected('Chế độ xem không hợp lệ', errors);
  return { name, query, columns };
}

/** Parameters in a fixed order (page, limit, sort, then the policy's filters), URL-encoded. */
export function canonicalQueryString(query: Record<string, string>, list: SavedViewList) {
  const params = new URLSearchParams();
  for (const key of [
    'page',
    'limit',
    'sort',
    ...Object.keys(list.policy.filters),
    ...(list.extraQueryKeys ?? []),
  ]) {
    if (Object.hasOwn(query, key)) params.append(key, query[key]);
  }
  return params.toString();
}

/**
 * Re-validates a stored view against the list's CURRENT policy (AC-COM-02-09). A field or value the
 * policy no longer supports is a canonical 400 VALIDATION_ERROR; no list query ever runs with it.
 */
export function applySavedView(stored: { query: unknown; columns: unknown }, list: SavedViewList) {
  const errors: CanonicalFieldError[] = [];
  const query = checkQuery(stored.query, list, errors);
  const columns = checkColumns(stored.columns, list, errors);
  if (errors.length > 0) rejected('Chế độ xem đã lưu không còn phù hợp với danh sách', errors);
  return { query, columns, query_string: canonicalQueryString(query, list) };
}
