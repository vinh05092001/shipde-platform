import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RawImport, RawSourceType } from '@shipde/contracts';
import { storedSessionToken } from '@/features/branch-activity/api';
import { clientRequestId } from '@/features/claim-policies/claim-policies-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';

export const SOURCE_TYPES: readonly RawSourceType[] = ['CARRIER_STATEMENT', 'BANK_STATEMENT'];
export const SOURCE_LABEL: Record<RawSourceType, string> = {
  CARRIER_STATEMENT: 'Bảng kê hãng vận chuyển',
  BANK_STATEMENT: 'Sao kê ngân hàng',
  SOURCE_ORDER: 'Tệp nguồn đơn hàng',
};
export const PAGE_SIZE = 25;

export function isRawSourceType(value: unknown): value is RawSourceType {
  return typeof value === 'string' && Object.hasOwn(SOURCE_LABEL, value);
}

export type SourceFilter = '' | RawSourceType;
export type FailureKind =
  | 'session'
  | 'stale-session'
  | 'forbidden'
  | 'validation'
  | 'too-large'
  | 'media-type'
  | 'unavailable'
  | 'unconfirmed'
  | 'not-found'
  | 'integrity'
  | 'mismatch'
  | 'unverified'
  | 'type-mismatch'
  | 'already-superseded'
  | 'already-in-lineage'
  | 'lineage-full'
  | 'lineage-conflict';

/** Fixed Vietnamese text per kind: server messages are never shown (FEAT-IMP-01 D20). */
const MESSAGES: Record<FailureKind, string> = {
  session: 'Phiên đăng nhập không còn hiệu lực.',
  'stale-session': 'Tab này đang dùng phiên cũ; một tab khác đã đăng nhập lại.',
  forbidden: 'Vai trò của bạn chưa được cấp quyền nhập bảng kê và sao kê ngân hàng.',
  validation: 'Yêu cầu không hợp lệ.',
  'too-large': 'Tệp vượt quá dung lượng cho phép. Chưa có gì được lưu.',
  'media-type': 'Máy chủ không nhận định dạng gửi lên. Chưa có gì được lưu.',
  unavailable: 'Chưa kết nối được kho lưu trữ. Chưa có gì được lưu; hãy thử lại.',
  unconfirmed:
    'Máy chủ trả lời không đúng định dạng. Tệp có thể đã được lưu; danh sách đã được tải lại để kiểm tra.',
  'not-found': 'Không tìm thấy tệp này trong dữ liệu của cửa hàng.',
  integrity:
    'Bản lưu của tệp không còn khớp mã SHA-256 đã ghi nhận. Không byte nào được gửi; sự cố đã được ghi lại.',
  mismatch:
    'Dữ liệu nhận được không khớp dung lượng hoặc mã SHA-256 đã ghi nhận. Chưa lưu gì xuống máy.',
  unverified: 'Trình duyệt không kiểm tra được mã SHA-256 (cần HTTPS). Chưa lưu gì xuống máy.',
  'type-mismatch': 'Tệp thay thế phải cùng loại nguồn với tệp đang dùng. Chưa thay gì.',
  'already-superseded': 'Tệp này đã được thay bằng một tệp khác. Lịch sử đã được tải lại.',
  'already-in-lineage': 'Tệp thay thế đã thuộc một chuỗi phiên bản. Lịch sử đã được tải lại.',
  'lineage-full': 'Chuỗi này đã đủ 100 phiên bản, không thay thêm được.',
  'lineage-conflict': 'Chuỗi phiên bản vừa thay đổi. Chưa thay gì; hãy thử lại.',
};

/** 409 codes of the supersede command (FEAT-IMP-01 D15, D27). */
const CONFLICTS: Record<string, FailureKind> = {
  RAW_IMPORT_SOURCE_TYPE_MISMATCH: 'type-mismatch',
  RAW_IMPORT_ALREADY_SUPERSEDED: 'already-superseded',
  RAW_IMPORT_ALREADY_IN_LINEAGE: 'already-in-lineage',
  RAW_IMPORT_LINEAGE_FULL: 'lineage-full',
  RAW_IMPORT_LINEAGE_CONFLICT: 'lineage-conflict',
};

/** Field codes of a 400 upload (raw-import-input.ts), each with fixed text. */
const FIELD_MESSAGES: Record<string, string> = {
  INVALID_FILE_TYPE: 'Chỉ nhận tệp .csv hoặc .xlsx (tệp .xlsx phải là tệp Excel thật).',
  EMPTY_FILE: 'Tệp không có nội dung.',
  REQUIRED: 'Tên tệp không hợp lệ. Hãy đổi tên tệp rồi chọn lại.',
  TOO_LONG: 'Tên tệp quá dài. Hãy đổi tên tệp rồi chọn lại.',
  INVALID_ENUM: 'Loại nguồn không hợp lệ.',
  OUT_OF_RANGE: 'Bộ lọc hoặc trang không hợp lệ.',
  SAME_FILE: 'Tệp không thể thay thế chính nó.',
};

export class RawImportApiError extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly correlationId: string,
    readonly fieldMessages: readonly string[] = []
  ) {
    super(MESSAGES[kind]);
    this.name = 'RawImportApiError';
  }
}

export const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA256 = /^[0-9a-f]{64}$/;
const TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/i;
export function isTimestamp(v: unknown) {
  const m = typeof v === 'string' ? TIMESTAMP.exec(v) : null;
  if (!m) return false;
  const day = new Date(0);
  day.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return day.getUTCMonth() === Number(m[2]) - 1 && day.getUTCDate() === Number(m[3]);
}
const KEYS =
  'id source_type file_name content_type size_bytes sha256 uploaded_by_user_id created_at';
const RAW_KEYS = KEYS.split(' ');

/** Strict RawImport decode (D21): a closed key set and every field in its contract format. */
export function isRawImport(v: unknown): v is RawImport {
  return (
    isObject(v) &&
    Object.keys(v).length === RAW_KEYS.length &&
    RAW_KEYS.every((k) => Object.hasOwn(v, k)) &&
    typeof v.id === 'string' &&
    UUID.test(v.id) &&
    isRawSourceType(v.source_type) &&
    typeof v.file_name === 'string' &&
    v.file_name.length > 0 &&
    v.file_name.length <= 255 &&
    typeof v.content_type === 'string' &&
    Number.isSafeInteger(v.size_bytes) &&
    (v.size_bytes as number) >= 1 &&
    typeof v.sha256 === 'string' &&
    SHA256.test(v.sha256) &&
    typeof v.uploaded_by_user_id === 'string' &&
    UUID.test(v.uploaded_by_user_id) &&
    isTimestamp(v.created_at)
  );
}

export const metaId = (body: unknown) =>
  isObject(body) && isObject(body.meta) && typeof body.meta.correlation_id === 'string'
    ? body.meta.correlation_id || null
    : null;

const errorCode = (body: unknown) =>
  isObject(body) && isObject(body.error) && typeof body.error.code === 'string'
    ? body.error.code
    : null;

function fieldMessages(body: unknown): string[] {
  const fields = isObject(body) && isObject(body.error) ? body.error.fields : null;
  if (!Array.isArray(fields)) return [];
  const known = fields.flatMap((f) =>
    isObject(f) && typeof f.code === 'string' && Object.hasOwn(FIELD_MESSAGES, f.code)
      ? [FIELD_MESSAGES[f.code]]
      : []
  );
  return [...new Set(known)];
}

/**
 * The failure an answer stands for, from its status; the body adds only ids, field codes and the
 * one code that tells an integrity failure from any other 500 (D24).
 */
export function failureOf(status: number, token: string, body: unknown, header: string | null) {
  let kind: FailureKind = 'unavailable';
  if (status === 401) kind = storedSessionToken() === token ? 'session' : 'stale-session';
  else if (status === 403) kind = 'forbidden';
  else if (status === 400) kind = 'validation';
  else if (status === 413) kind = 'too-large';
  else if (status === 415) kind = 'media-type';
  else if (status === 404) kind = 'not-found';
  else if (status === 500 && errorCode(body) === 'RAW_IMPORT_INTEGRITY_FAILED') kind = 'integrity';
  else if (status === 409) {
    const code = errorCode(body) ?? '';
    kind = Object.hasOwn(CONFLICTS, code) ? CONFLICTS[code] : 'unavailable';
  }
  const id = metaId(body) || header || clientRequestId();
  return new RawImportApiError(kind, id, kind === 'validation' ? fieldMessages(body) : []);
}

export async function call(token: string, path: string, init: RequestInit) {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      ...init,
      cache: 'no-store',
      headers: { ...init.headers, Authorization: `Bearer ${token}`, Accept: 'application/json' },
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new RawImportApiError('unavailable', clientRequestId());
  }
  const body: unknown = await response.json().catch(() => null);
  return { response, body, header: response.headers.get('x-correlation-id') };
}

export interface RawImportPage {
  items: RawImport[];
  hasMore: boolean;
}

/** One page of the session tenant's raw files (D21); any off-contract answer is a failure. */
export async function fetchRawImports(
  token: string,
  source: SourceFilter,
  offset: number,
  signal: AbortSignal
): Promise<RawImportPage> {
  const query = new URLSearchParams({ limit: String(PAGE_SIZE), offset: String(offset) });
  if (source) query.set('source_type', source);
  const { response, body, header } = await call(token, `/api/v1/raw-imports?${query}`, { signal });
  if (response.status !== 200) {
    if (response.ok) throw new RawImportApiError('unavailable', metaId(body) || clientRequestId());
    throw failureOf(response.status, token, body, header);
  }
  const data = isObject(body) && metaId(body) ? body.data : null;
  if (
    !isObject(data) ||
    typeof data.has_more !== 'boolean' ||
    !Array.isArray(data.items) ||
    data.items.length > PAGE_SIZE ||
    !data.items.every(isRawImport)
  ) {
    throw new RawImportApiError('unavailable', metaId(body) || header || clientRequestId());
  }
  return { items: data.items as RawImport[], hasMore: data.has_more };
}

export interface UploadOutcome {
  rawImport: RawImport;
  duplicate: boolean;
}

/** Sends the exact bytes of `file` (D20). 201 stored, 200 duplicate; anything else rejects. */
export async function uploadRawImport(
  token: string,
  source: RawSourceType,
  file: Blob,
  fileName: string
): Promise<UploadOutcome> {
  const query = new URLSearchParams({ source_type: source, file_name: fileName });
  const { response, body, header } = await call(token, `/api/v1/raw-imports?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
  });
  if (!response.ok) throw failureOf(response.status, token, body, header);
  const data = isObject(body) && metaId(body) ? body.data : null;
  const expected = response.status === 200 ? true : response.status === 201 ? false : null;
  if (
    expected === null ||
    !isObject(data) ||
    data.duplicate !== expected ||
    !isRawImport(data.raw_import)
  ) {
    throw new RawImportApiError('unconfirmed', metaId(body) || header || clientRequestId());
  }
  return { rawImport: data.raw_import, duplicate: expected };
}

const TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  dateStyle: 'short',
  timeStyle: 'medium',
});
export const formatTime = (iso: string) => TIME.format(new Date(iso));

export function formatSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  const unit = bytes < 1024 * 1024 ? 'KB' : 'MB';
  const value = bytes / (unit === 'KB' ? 1024 : 1024 * 1024);
  return `${value.toLocaleString('vi-VN', { maximumFractionDigits: 1 })} ${unit}`;
}
