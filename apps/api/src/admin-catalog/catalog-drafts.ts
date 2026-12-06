import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

/** D8: new revisions are `CATALOG-YYYY-MM-DD`, so A1's descending order is chronological. */
const REVISION = /^CATALOG-([0-9]{4})-([0-9]{2})-([0-9]{2})$/;
/** D8: exactly one key; any other key, a duplicate or a non-string value is rejected. */
const CREATE =
  /^[ \t\r\n]*\{[ \t\r\n]*"catalog_revision"[ \t\r\n]*:[ \t\r\n]*"([^"\\]{0,40})"[ \t\r\n]*\}[ \t\r\n]*$/;
export const DESCRIPTION_MAX = 2000;

type Field =
  | { type: 'text'; column: string; max: number; nullable?: true }
  | { type: 'bool'; column: string };
const text = (column: string, max: number, nullable?: true): Field => ({
  type: 'text',
  column,
  max,
  nullable,
});
const bool = (column: string): Field => ({ type: 'bool', column });

/** D9: editable fields per row kind (API name → Prisma field). Codes, keys and evidence are not. */
export const ROW_KINDS = {
  carriers: {
    entity: 'Carrier',
    fields: {
      name: text('name', 100),
      description: text('description', DESCRIPTION_MAX, true),
      is_active: bool('isActive'),
    },
  },
  services: {
    entity: 'CarrierService',
    fields: {
      name: text('name', 150),
      description: text('description', DESCRIPTION_MAX),
      is_active: bool('isActive'),
    },
  },
  statuses: {
    entity: 'CanonicalStatusReference',
    fields: { label: text('label', 100), description: text('description', DESCRIPTION_MAX) },
  },
  'fee-components': {
    entity: 'FeeComponentReference',
    fields: {
      name: text('name', 100),
      description: text('description', DESCRIPTION_MAX),
      is_refundable: bool('isRefundable'),
      vat_applicable: bool('vatApplicable'),
    },
  },
  mappings: {
    entity: 'CatalogCompatibilityMapping',
    fields: {
      disposition: text('disposition', 20),
      canonical_code: text('canonicalCode', 50, true),
    },
  },
} as const satisfies Record<string, { entity: string; fields: Record<string, Field> }>;

export type RowKind = keyof typeof ROW_KINDS;
/** API field name → new value, only the fields the body names. */
export type RowChanges = Record<string, string | boolean | null>;

type FieldError = { field: string; code: string; message: string };

export function invalid(fields: FieldError[]) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu danh mục không hợp lệ',
    false,
    undefined,
    fields
  );
}

const fieldError = (field: string, code = 'INVALID_VALUE'): FieldError => ({
  field,
  code,
  message: 'Kiểm tra trường này',
});

export function notFound() {
  return new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy dòng danh mục');
}

export function revisionExists() {
  return new CanonicalApiException(409, 'CATALOG_REVISION_EXISTS', 'Phiên bản danh mục đã tồn tại');
}

export function notEditable() {
  return new CanonicalApiException(
    409,
    'CATALOG_REVISION_NOT_EDITABLE',
    'Chỉ sửa được phiên bản danh mục đang ở trạng thái nháp'
  );
}

/** A real calendar date in the `CATALOG-YYYY-MM-DD` form. */
export function isRevisionId(value: unknown): value is string {
  const m = typeof value === 'string' ? REVISION.exec(value) : null;
  if (!m) return false;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
  );
}

/** D10: editing and publishing hold the same register row lock. */
export async function lockCatalogDraft(tx: Prisma.TransactionClient, revision: string) {
  const [draft] = await tx.$queryRaw<Array<{ status: string; source_revision: string }>>`
    SELECT status, source_revision FROM carrier_catalog_drafts
    WHERE catalog_revision = ${revision} FOR UPDATE`;
  return draft;
}

/** D8: the new identifier, read from the raw text; it must sort after the live revision. */
export function newRevision(body: string | null | undefined, live: string): string {
  const m = typeof body === 'string' ? CREATE.exec(body) : null;
  if (!m || !isRevisionId(m[1]) || m[1] <= live) throw invalid([fieldError('catalog_revision')]);
  return m[1];
}

/** D10: the path target, checked after authorization; anything unknown is the canonical 404. */
export function rowTarget(revision: unknown, kind: unknown, id: unknown) {
  if (!isRevisionId(revision) || typeof kind !== 'string' || !Object.hasOwn(ROW_KINDS, kind))
    throw notFound();
  if (!isUuid(id)) throw notFound();
  return { revision, kind: kind as RowKind, id: id.toLowerCase() };
}

function parseObject(body: string | null | undefined): Record<string, unknown> {
  let value: unknown;
  try {
    value = typeof body === 'string' ? JSON.parse(body) : undefined;
  } catch {
    value = undefined;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw invalid([fieldError('body')]);
  return value as Record<string, unknown>;
}

/**
 * D9: the body names at least one editable field of the kind and nothing else. An unknown key is
 * reported as `body`, so submitted text is never echoed. Text is trimmed and length-checked.
 */
export function rowChanges(kind: RowKind, body: string | null | undefined): RowChanges {
  const input = parseObject(body);
  const fields: Record<string, Field> = ROW_KINDS[kind].fields;
  const keys = Object.keys(input);
  if (keys.length === 0 || keys.some((key) => !Object.hasOwn(fields, key)))
    throw invalid([fieldError('body')]);
  const changes: RowChanges = {};
  const errors: FieldError[] = [];
  for (const key of keys) {
    const spec = fields[key];
    const value = input[key];
    if (spec.type === 'bool') {
      if (typeof value === 'boolean') changes[key] = value;
      else errors.push(fieldError(key));
    } else if (value === null && spec.nullable) {
      changes[key] = null;
    } else if (typeof value !== 'string' || value.trim() === '') {
      errors.push(fieldError(key, 'REQUIRED'));
    } else if (value.trim().length > spec.max) {
      errors.push(fieldError(key, 'TOO_LONG'));
    } else changes[key] = value.trim();
  }
  if (kind === 'mappings') errors.push(...mappingErrors(changes, errors));
  if (errors.length > 0) throw invalid(errors);
  return changes;
}

/** D9: a mapping is UNMAPPED with a null code, or MAPPED with a code; both fields together. */
function mappingErrors(changes: RowChanges, earlier: FieldError[]): FieldError[] {
  if (earlier.length > 0) return [];
  if (!('disposition' in changes)) return [fieldError('disposition', 'REQUIRED')];
  if (!('canonical_code' in changes)) return [fieldError('canonical_code', 'REQUIRED')];
  const { disposition, canonical_code: code } = changes;
  if (disposition === 'UNMAPPED') return code === null ? [] : [fieldError('canonical_code')];
  if (disposition === 'MAPPED')
    return code === null ? [fieldError('canonical_code', 'REQUIRED')] : [];
  return [fieldError('disposition')];
}

export function unknownCode() {
  return invalid([fieldError('canonical_code', 'UNKNOWN_CODE')]);
}
