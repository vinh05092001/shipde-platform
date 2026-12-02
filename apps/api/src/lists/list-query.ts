import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';

/** FEAT-COM-02: shared page, filter and sort parameters of a server-side list. */
export const MAX_LIST_PAGE = 10000;

export type SortDirection = 'asc' | 'desc';

export interface ListPolicy<S extends string, F extends string> {
  defaultLimit: number;
  maxLimit: number;
  sortFields: readonly S[];
  filters: Readonly<Record<F, readonly string[]>>;
}

export interface ListQuery<S extends string, F extends string> {
  /** True only when the client sent `page` or `limit`; otherwise the list returns every row. */
  paged: boolean;
  page: number;
  limit: number;
  skip: number;
  sort: { field: S; direction: SortDirection } | null;
  filters: Partial<Record<F, string>>;
}

const POSITIVE_INTEGER = /^[1-9]\d{0,5}$/;

function fieldError(field: string, message: string): CanonicalFieldError {
  return { field, code: 'INVALID', message };
}

function integer(
  raw: unknown,
  field: string,
  fallback: number,
  max: number,
  errors: CanonicalFieldError[]
) {
  if (raw === undefined) return fallback;
  if (typeof raw === 'string' && POSITIVE_INTEGER.test(raw) && Number(raw) <= max) {
    return Number(raw);
  }
  errors.push(fieldError(field, `Phải là số nguyên từ 1 đến ${max}`));
  return fallback;
}

/**
 * Parses a raw query against the list's policy. Unknown, repeated or malformed parameters fail
 * closed with 400 VALIDATION_ERROR before any read; nothing is coerced or forwarded as a predicate.
 */
export function parseListQuery<S extends string, F extends string>(
  raw: Record<string, unknown>,
  policy: ListPolicy<S, F>
): ListQuery<S, F> {
  const errors: CanonicalFieldError[] = [];
  const filterKeys = Object.keys(policy.filters) as F[];
  const known = new Set<string>(['page', 'limit', 'sort', ...filterKeys]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) errors.push(fieldError(key, 'Tham số không được hỗ trợ'));
  }

  const page = integer(raw.page, 'page', 1, MAX_LIST_PAGE, errors);
  const limit = integer(raw.limit, 'limit', policy.defaultLimit, policy.maxLimit, errors);

  let sort: ListQuery<S, F>['sort'] = null;
  if (raw.sort !== undefined) {
    const value = typeof raw.sort === 'string' ? raw.sort : '';
    const direction: SortDirection = value.startsWith('-') ? 'desc' : 'asc';
    const field = policy.sortFields.find((f) => f === value.replace(/^-/, ''));
    if (field) sort = { field, direction };
    else errors.push(fieldError('sort', 'Trường sắp xếp không được hỗ trợ'));
  }

  const filters: Partial<Record<F, string>> = {};
  for (const key of filterKeys) {
    const value = raw[key];
    if (value === undefined) continue;
    if (typeof value === 'string' && policy.filters[key].includes(value)) filters[key] = value;
    else errors.push(fieldError(key, 'Giá trị lọc không hợp lệ'));
  }

  if (errors.length > 0) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Tham số danh sách không hợp lệ',
      false,
      undefined,
      errors
    );
  }
  const paged = raw.page !== undefined || raw.limit !== undefined;
  return { paged, page, limit, skip: (page - 1) * limit, sort, filters };
}

/**
 * Requested order with a unique `id` tie-breaker so adjacent pages never repeat or skip a row.
 * Without a requested sort the list keeps its own fallback order, also ending in `id`.
 */
export function listOrderBy<S extends string>(
  sort: { field: S; direction: SortDirection } | null,
  fallback: Record<string, SortDirection>[]
): Record<string, SortDirection>[] {
  const primary = sort
    ? [{ [sort.field]: sort.direction } as Record<string, SortDirection>]
    : fallback;
  return [...primary, { id: 'asc' }];
}

/** `limit` is null when the client did not ask for paging and the response holds every row. */
export function listMeta(
  query: { paged: boolean; page: number; limit: number },
  total: number,
  correlationId: string
) {
  const limit = query.paged ? query.limit : null;
  return { correlation_id: correlationId, total, page: query.page, limit };
}
