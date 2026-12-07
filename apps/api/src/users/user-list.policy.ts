import { HttpStatus } from '@nestjs/common';
import type { Prisma, RoleEnum } from '@prisma/client';
import { MERCHANT_USER_ROLES } from './users.dto';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import {
  parseListQuery,
  type ListPolicy,
  type ListQuery,
  type SortDirection,
} from '../lists/list-query';

/**
 * FEAT-COM-02 A3b list policy for GET /api/v1/users. The users list was always paged, so it stays
 * paged with limit 20 when the caller sends no paging (D13). The role and status filters keep the
 * upper-case values of the published contract; status still matches the stored value
 * case-insensitively, as before.
 */
export const USER_LIST_POLICY = {
  defaultLimit: 20,
  maxLimit: 100,
  sortFields: ['full_name', 'email', 'created_at'],
  filters: {
    role: MERCHANT_USER_ROLES,
    status: ['ACTIVE', 'SUSPENDED', 'DISABLED', 'PENDING_VERIFICATION', 'INVITED'],
  },
} as const satisfies ListPolicy<'full_name' | 'email' | 'created_at', 'role' | 'status'>;

/** Free-text search stays a users-list parameter (FEAT-COM-01 owns a shared search later). */
export const MAX_USER_SEARCH_LENGTH = 100;

export type UserListQuery = ListQuery<
  (typeof USER_LIST_POLICY.sortFields)[number],
  keyof typeof USER_LIST_POLICY.filters
> & { search: string | null };

/** Order used before FEAT-COM-02 when no sort is requested: newest first. */
export const USER_FALLBACK_ORDER: Record<string, SortDirection>[] = [{ created_at: 'desc' }];

function searchError(raw: unknown): CanonicalFieldError | null {
  if (raw === undefined) return null;
  if (typeof raw === 'string' && [...raw.trim()].length <= MAX_USER_SEARCH_LENGTH) return null;
  return {
    field: 'search',
    code: 'INVALID',
    message: `Phải là một chuỗi tối đa ${MAX_USER_SEARCH_LENGTH} ký tự`,
  };
}

/**
 * Parses the users-list query with the shared parser plus the existing `search` parameter. Every
 * invalid parameter is reported in one 400 VALIDATION_ERROR before any user read.
 */
export function parseUserListQuery(raw: Record<string, unknown>): UserListQuery {
  const { search, ...rest } = raw;
  const searchFailure = searchError(search);
  let base: ListQuery<
    (typeof USER_LIST_POLICY.sortFields)[number],
    keyof typeof USER_LIST_POLICY.filters
  >;
  try {
    base = parseListQuery(rest, USER_LIST_POLICY);
  } catch (error) {
    if (searchFailure && error instanceof CanonicalApiException) {
      throw validationError([...(error.fields ?? []), searchFailure]);
    }
    throw error;
  }
  if (searchFailure) throw validationError([searchFailure]);
  const trimmed = typeof search === 'string' ? search.trim() : '';
  return { ...base, search: trimmed.length > 0 ? trimmed : null };
}

function validationError(fields: CanonicalFieldError[]) {
  return new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số danh sách không hợp lệ',
    false,
    undefined,
    fields
  );
}

/** One tenant and filter predicate shared by the rows and the total. */
export function userListWhere(merchantId: string, query: UserListQuery): Prisma.UserWhereInput {
  const { role, status } = query.filters;
  return {
    merchant_id: merchantId,
    // The role allowlist is a subset of RoleEnum.
    ...(role ? { role: role as RoleEnum } : {}),
    ...(status ? { status: { equals: status, mode: 'insensitive' } } : {}),
    ...(query.search
      ? {
          OR: [
            { full_name: { contains: query.search, mode: 'insensitive' } },
            { email: { contains: query.search, mode: 'insensitive' } },
            { phone: { contains: query.search, mode: 'insensitive' } },
          ],
        }
      : {}),
  };
}
