import { createHash } from 'node:crypto';
import { Prisma, type SourceOrderImport } from '@prisma/client';
import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { fitFileName, MAX_RAW_FILE_NAME, sanitizeFileName } from '../raw-imports/raw-import-input';
import { analyseSourceOrders, type AnalysedRow } from './source-order-profile';
import { TEMPLATE_VERSION } from './source-order-template';

export type Revision = components['schemas']['SourceOrderImportRevision'];
type Profile = ReturnType<typeof analyseSourceOrders>['profile'];

/** D10: the mapping is template v1; the normalization rules are the A1 D4 cell rules. */
export const SOURCE_ORDER_VERSIONS = {
  mapping_version: TEMPLATE_VERSION,
  normalization_version: 1,
} as const;
/** Rows per insert, well inside PostgreSQL's bind-parameter limit (D10). */
export const ROW_CHUNK = 1000;

function invalid(field: string, code: string, message: string): never {
  throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, undefined, [
    { field, code, message },
  ]);
}

/** D13: required, final path segment, sanitized as FEAT-IMP-01 does, and a `.csv` name. */
export function stagingFileName(value: unknown): string {
  if (typeof value === 'string' && Array.from(value).length > MAX_RAW_FILE_NAME)
    invalid('file_name', 'TOO_LONG', `Tối đa ${MAX_RAW_FILE_NAME} ký tự`);
  const name = typeof value === 'string' ? sanitizeFileName(value) : '';
  if (!name) invalid('file_name', 'REQUIRED', 'Tên tệp hợp lệ là bắt buộc');
  if (!/\.csv$/i.test(name)) invalid('file_name', 'INVALID_FILE_TYPE', 'Chỉ chấp nhận tệp .csv');
  return fitFileName(name, name.split('.').pop()!);
}

/**
 * D9, D13: the A1 profile plus every analysed row. A file-level problem is refused whole by the
 * profile; a U+0000 character is refused because PostgreSQL text cannot hold it.
 */
export function analyseForStaging(text: string) {
  if (text.includes('\u0000')) {
    invalid('content', 'INVALID_ENCODING', 'Tệp chứa ký tự không được hỗ trợ');
  }
  return analyseSourceOrders(text);
}

function rowStatus(r: AnalysedRow): 'VALID' | 'WARNING' | 'ERROR' {
  if (r.issues.some((i) => i.severity === 'ERROR')) return 'ERROR';
  return r.issues.length > 0 ? 'WARNING' : 'VALID';
}

/** D10: one stored row with its lineage; only values that passed D4 become canonical columns. */
export function stagedRow(merchantId: string, importId: string, r: AnalysedRow) {
  const v = r.valid;
  return {
    import_id: importId,
    merchant_id: merchantId,
    row_number: r.row,
    status: rowStatus(r),
    raw_payload: r.raw,
    raw_sha256: createHash('sha256').update(JSON.stringify(r.raw)).digest('hex'),
    source_order_id: v.source_order_id ?? null,
    expected_cod_vnd: v.expected_cod_vnd === undefined ? null : BigInt(v.expected_cod_vnd),
    carrier_code: v.carrier_code ?? null,
    waybill: v.waybill ?? null,
    delivery_status: v.delivery_status ?? null,
    canonical: v,
    issues: r.issues.length
      ? (r.issues.map(({ field, code, severity }) => ({
          field,
          code,
          severity,
        })) as Prisma.InputJsonArray)
      : Prisma.DbNull,
  };
}

/** D10, D14: the revision columns and the audit facts (no file name, value or column name). */
export function revisionFacts(profile: Profile, fileBytes: number, sha256: string) {
  return {
    status: profile.blocked ? 'BLOCKED' : 'STAGED',
    file_size_bytes: fileBytes,
    file_sha256: sha256,
    ...SOURCE_ORDER_VERSIONS,
    row_count: profile.row_count,
    valid_row_count: profile.valid_row_count,
    warning_row_count: profile.warning_row_count,
    error_row_count: profile.error_row_count,
    expected_cod_total_vnd: profile.expected_cod_total_vnd,
  };
}

/** D14: every stored column except the tenant and the private storage path. */
export function revisionView(row: SourceOrderImport): Revision {
  const { merchant_id: _tenant, storage_path: _path, ...stored } = row;
  const total = Number(row.expected_cod_total_vnd);
  // Stored totals are at most 50 000 ten-digit amounts (D6); anything else is a defect.
  if (!Number.isSafeInteger(total)) throw new Error('Stored COD total is not a safe integer');
  return {
    ...stored,
    status: row.status as Revision['status'],
    expected_cod_total_vnd: total,
    profile: row.profile as unknown as Revision['profile'],
    created_at: row.created_at.toISOString(),
  };
}
