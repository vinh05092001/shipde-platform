import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';

function invalid(field: string, detail: string): never {
  throw new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số tra cứu tệp đính kèm không hợp lệ.',
    false,
    undefined,
    [{ field, code: 'INVALID', message: detail }]
  );
}

function integer(query: Record<string, unknown>, field: string, fallback: number, max: number) {
  const value = query[field];
  if (value === undefined) return fallback;
  const n = typeof value === 'string' && /^\d{1,7}$/.test(value) ? Number(value) : 0;
  if (n < 1 || n > max) invalid(field, `${field} phải là số nguyên từ 1 đến ${max}.`);
  return n;
}

/** A3a reads return evidence only; other entity types arrive with their own permission rules. */
export function attachmentListQuery(query: Record<string, unknown>) {
  const { entity_type, entity_id } = query;
  if (entity_type !== undefined && entity_type !== 'RETURN')
    invalid('entity_type', 'Chỉ hỗ trợ entity_type RETURN.');
  if (
    entity_id !== undefined &&
    (typeof entity_id !== 'string' || !entity_id.trim() || entity_id.length > 255)
  )
    invalid('entity_id', 'entity_id phải là chuỗi từ 1 đến 255 ký tự.');
  return {
    entity_id: typeof entity_id === 'string' ? entity_id.trim() : undefined,
    page: integer(query, 'page', 1, 1_000_000),
    page_size: integer(query, 'page_size', 20, 100),
  };
}

export type AttachmentListQuery = ReturnType<typeof attachmentListQuery>;

/** Stored entity reference: UUIDs in canonical lowercase, other references as submitted. */
export function canonicalEntityId(ref: string) {
  const trimmed = ref.trim();
  return isUuid(trimmed) ? trimmed.toLowerCase() : trimmed;
}

/** The exact path segment must be a UUID: isUuid trims, but the uuid column does not. */
export function attachmentId(id: unknown): string {
  if (typeof id !== 'string' || id !== id.trim() || !isUuid(id))
    invalid('id', 'Mã tệp đính kèm phải là UUID.');
  return id.toLowerCase();
}

/** Canonical parent claim UUID from a claim-scoped attachment path segment. */
export function claimIdParam(id: unknown): string {
  if (typeof id !== 'string' || id !== id.trim() || !isUuid(id))
    invalid('claim_id', 'Mã hồ sơ khiếu nại phải là UUID.');
  return id.toLowerCase();
}

export function statementIdParam(id: unknown): string {
  if (typeof id !== 'string' || id !== id.trim() || !isUuid(id))
    invalid('statement_id', 'Mã bảng kê phải là UUID.');
  return id.toLowerCase();
}

export function findingIdParam(id: unknown): string {
  if (typeof id !== 'string' || id !== id.trim() || !isUuid(id))
    invalid('finding_id', 'Mã phát hiện phải là UUID.');
  return id.toLowerCase();
}

const PARENT_LIST_QUERY_KEYS = new Set(['page', 'page_size']);

/** Parent-scoped lists only accept pagination. */
export function parentAttachmentListQuery(query: Record<string, unknown>) {
  for (const key of Object.keys(query)) {
    if (!PARENT_LIST_QUERY_KEYS.has(key)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Tham số tra cứu tệp đính kèm không hợp lệ.',
        false,
        undefined,
        [
          {
            field: 'query',
            code: 'NOT_ALLOWED',
            message: 'Chỉ hỗ trợ tham số phân trang page và page_size.',
          },
        ]
      );
    }
  }
  return {
    page: integer(query, 'page', 1, 1_000_000),
    page_size: integer(query, 'page_size', 20, 100),
  };
}
