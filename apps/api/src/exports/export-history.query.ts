import { HttpStatus } from '@nestjs/common';
import { ExportErrorCode, ExportJobStatus, ExportResource } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../branches/branches.service';

/** The validated GET /exports query (D-A4-5, D-A4-6). */
export interface ExportHistoryQuery {
  resource: ExportResource | null;
  status: ExportJobStatus | null;
  limit: number;
  cursor: { time: string; id: string } | null;
}

const QUERY_FIELDS = new Set(['resource', 'status', 'limit', 'cursor']);
const RESOURCES = new Set<string>(Object.values(ExportResource));
const STATUSES = new Set<string>(Object.values(ExportJobStatus));
/** created_at as PostgreSQL renders it with microseconds in UTC. */
const MICROSECOND_TIME = /^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/;

function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    ExportErrorCode.VALIDATION_ERROR,
    'Tham số lịch sử xuất dữ liệu không hợp lệ',
    false,
    'Vui lòng tải lại trang đầu của lịch sử xuất dữ liệu',
    fields
  );
}

function field(name: string, code: string, message: string): CanonicalFieldError {
  return { field: name, code, message };
}

/** The cursor binds the merchant and both filters, so it cannot continue another listing. */
export function encodeHistoryCursor(
  merchantId: string,
  query: Pick<ExportHistoryQuery, 'resource' | 'status'>,
  time: string,
  id: string
): string {
  const tuple = [merchantId, query.resource, query.status, time, id];
  return Buffer.from(JSON.stringify(tuple)).toString('base64url');
}

function decodeCursor(
  value: string,
  merchantId: string,
  resource: string | null,
  status: string | null
): { time: string; id: string } | null {
  if (!value.length || value.length > 512) return null;
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) return null;
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!Array.isArray(decoded) || decoded.length !== 5) return null;
  const [shop, cursorResource, cursorStatus, time, id] = decoded;
  if (shop !== merchantId || cursorResource !== resource || cursorStatus !== status) return null;
  if (typeof id !== 'string' || !isUuid(id) || id !== id.trim().toLowerCase()) return null;
  if (typeof time !== 'string' || !MICROSECOND_TIME.test(time)) return null;
  const milliseconds = time.slice(0, -4) + 'Z';
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds) return null;
  return { time, id };
}

/**
 * Validates the raw Express query fail-closed: unknown keys, repeated keys, unknown statuses,
 * bad limits and foreign cursors are 400 VALIDATION_ERROR; an unknown resource is 400
 * UNSUPPORTED_RESOURCE, as on POST /exports.
 */
export function parseExportHistoryQuery(raw: unknown, merchantId: string): ExportHistoryQuery {
  const query = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const errors: CanonicalFieldError[] = [];
  const text: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (!QUERY_FIELDS.has(key)) {
      errors.push(field(key, 'UNSUPPORTED_FIELD', `Tham số '${key}' không được hỗ trợ`));
    } else if (typeof value !== 'string') {
      errors.push(field(key, 'INVALID_TYPE', `Tham số '${key}' chỉ được truyền một lần`));
    } else {
      text[key] = value;
    }
  }
  const status = text.status ?? null;
  if (status !== null && !STATUSES.has(status)) {
    errors.push(field('status', 'INVALID_VALUE', 'Trạng thái tác vụ xuất không hợp lệ'));
  }
  let limit = 25;
  if (text.limit !== undefined) {
    if (/^[1-9]\d{0,2}$/.test(text.limit) && Number(text.limit) <= 100) limit = Number(text.limit);
    else errors.push(field('limit', 'INVALID_VALUE', 'Số dòng mỗi trang phải từ 1 đến 100'));
  }
  if (errors.length) invalid(errors);

  const resource = text.resource ?? null;
  if (resource !== null && !RESOURCES.has(resource)) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      ExportErrorCode.UNSUPPORTED_RESOURCE,
      'Chỉ hỗ trợ lịch sử xuất người dùng hoặc kho hàng'
    );
  }
  let cursor: ExportHistoryQuery['cursor'] = null;
  if (text.cursor !== undefined) {
    cursor = decodeCursor(text.cursor, merchantId, resource, status);
    if (!cursor) invalid([field('cursor', 'INVALID_VALUE', 'Con trỏ phân trang không hợp lệ')]);
  }
  return {
    resource: resource as ExportResource | null,
    status: status as ExportJobStatus | null,
    limit,
    cursor,
  };
}
