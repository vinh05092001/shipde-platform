import { ExceptionCaseStatusEnum, ExceptionTypeEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';

const TYPES = Object.values(ExceptionTypeEnum);
const STATUSES = Object.values(ExceptionCaseStatusEnum);
/** D3: cases in these states are finished and leave the default workbox. */
export const CLOSED: readonly ExceptionCaseStatusEnum[] = ['RESCUED', 'RETURNED', 'UNRESOLVED'];

const FIELDS = ['page', 'page_size', 'type', 'status'];

export type WorkboxQuery = {
  page: number;
  page_size: number;
  type?: ExceptionTypeEnum;
  status?: ExceptionCaseStatusEnum;
};

// Field names only: submitted values never enter an error body.
function invalid(field: string): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Bộ lọc hộp việc ngoại lệ không hợp lệ',
    false,
    undefined,
    [{ field, code: 'INVALID_VALUE', message: 'Kiểm tra trường này' }]
  );
}

function bounded(raw: unknown, fallback: number, max: number, field: string) {
  if (raw === undefined) return fallback;
  const n = typeof raw === 'string' && /^[1-9][0-9]{0,5}$/.test(raw) ? Number(raw) : 0;
  if (n < 1 || n > max) invalid(field);
  return n;
}

function oneOf<T extends string>(raw: unknown, allowed: readonly T[], field: string) {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string' || !allowed.includes(raw as T)) invalid(field);
  return raw as T;
}

/** Strict query: known keys only, each at most once; page <= 100000, page_size 1..200 (default 50). */
export function workboxQuery(query: Record<string, unknown>): WorkboxQuery {
  const unknown = Object.keys(query).find((key) => !FIELDS.includes(key));
  if (unknown !== undefined) invalid('query');
  return {
    page: bounded(query.page, 1, 100000, 'page'),
    page_size: bounded(query.page_size, 50, 200, 'page_size'),
    type: oneOf(query.type, TYPES, 'type'),
    status: oneOf(query.status, STATUSES, 'status'),
  };
}
