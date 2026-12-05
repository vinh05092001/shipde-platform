import { ImportIssueSeverity, ImportRowStatus, type ImportTemplateType } from '@shipde/contracts';
import {
  isCount,
  isDateTime,
  isRecord,
  readJson,
  request,
  toImportRequestError,
  UUID_RE,
} from './api';
import { decodeHistoryItem, historyErrorMessage, type ImportHistoryItem } from './history-api';
import { IMPORT_TEMPLATE_LABEL, type ImportRequestError } from './import-state';

/** Rows per page of the row results (D-B1c-4); the API allows 1-200. */
export const ROWS_PAGE_SIZE = 50;
/** Longest issue message rendered (D-B1c-5). */
export const ISSUE_MESSAGE_MAX = 300;

/** One revision entry in the detail DTO, including its optional promoted timestamp (Slice B1d). */
export type ImportRevisionView = ImportHistoryItem & {
  readonly promoted_at: string | null;
};

/** The detail fields this slice renders (D-B1c-3, Slice B1d). */
export type ImportDetailView = ImportRevisionView & {
  readonly file_hash: string;
  readonly updated_at: string;
  /** Newest first, as the API returns them. */
  readonly revisions: readonly ImportRevisionView[];
};

export type RowFilter = 'ALL' | ImportRowStatus;

export async function fetchImportIssues(token: string, id: string, signal: AbortSignal) {
  if (!UUID_RE.test(id)) throw toImportRequestError(undefined, null, true);
  const response = await request(
    `/api/v1/imports/${id}/issues/export`,
    { method: 'GET', signal, headers: { Accept: 'text/csv' } },
    token,
    () => {}
  );
  if (response.status !== 200)
    throw toImportRequestError(response.status, await readJson(response));
  if (response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'text/csv')
    throw toImportRequestError(response.status, null, true);
  const blob = await response.blob().catch(() => null);
  if (!blob?.size) throw toImportRequestError(response.status, null, true);
  return blob;
}

export interface RowIssueView {
  readonly severity: ImportIssueSeverity;
  readonly field: string | null;
  readonly code: string;
  readonly message: string;
}

/** One row result without raw_data, normalized_data or scope_identifier (D-B1c-4). */
export interface RowResultView {
  readonly id: string;
  readonly row_number: number;
  readonly status: ImportRowStatus;
  readonly issues: readonly RowIssueView[];
}

export interface RowPage {
  readonly rows: readonly RowResultView[];
  readonly total: number;
  readonly page: number;
  readonly limit: number;
}

const ignoreStatus = () => {};
const ROW_STATUSES: readonly string[] = Object.values(ImportRowStatus);
const SEVERITIES: readonly string[] = Object.values(ImportIssueSeverity);
const ISSUE_CODE = /^[A-Z][A-Z0-9_]{0,63}$/;

function decodeRevisionItem(
  raw: unknown,
  templateType: ImportTemplateType
): ImportRevisionView | null {
  const item = decodeHistoryItem(raw, templateType);
  if (!item || !isRecord(raw)) return null;
  const promotedAt = raw.promoted_at;
  if (promotedAt !== undefined && promotedAt !== null && !isDateTime(promotedAt)) return null;
  const promotedBy = raw.promoted_by_user_id;
  if (promotedBy !== undefined && promotedBy !== null && typeof promotedBy !== 'string')
    return null;
  return Object.freeze({
    ...item,
    promoted_at: typeof promotedAt === 'string' ? promotedAt : null,
  });
}

/** ImportDetailResponse, decoded strictly; mapping and preview_rows are never read (D-B1c-3). */
export function decodeImportDetail(
  body: unknown,
  templateType: ImportTemplateType = 'branches'
): ImportDetailView | null {
  if (!isRecord(body) || body.success !== true || !isRecord(body.data)) return null;
  if (!isRecord(body.meta) || typeof body.meta.correlation_id !== 'string') return null;
  const { import: raw, mapping, preview_rows, revisions } = body.data;
  if (!Array.isArray(mapping) || !Array.isArray(preview_rows) || !Array.isArray(revisions))
    return null;
  const item = decodeRevisionItem(raw, templateType);
  if (!item || !isRecord(raw)) return null;
  const list: ImportRevisionView[] = [];
  for (const revision of revisions) {
    const decoded = decodeRevisionItem(revision, templateType);
    if (!decoded) return null;
    list.push(decoded);
  }
  // decodeImportResult has already checked file_hash (non-empty) and updated_at (RFC 3339).
  return Object.freeze({
    ...item,
    file_hash: raw.file_hash as string,
    updated_at: raw.updated_at as string,
    revisions: Object.freeze(list),
  });
}

function decodeIssue(raw: unknown): RowIssueView | null {
  if (!isRecord(raw)) return null;
  const { severity, field, code, message } = raw;
  if (typeof severity !== 'string' || !SEVERITIES.includes(severity)) return null;
  if (typeof code !== 'string' || !ISSUE_CODE.test(code)) return null;
  if (typeof message !== 'string') return null;
  if (field !== undefined && field !== null && typeof field !== 'string') return null;
  const text =
    message.length > ISSUE_MESSAGE_MAX ? `${message.slice(0, ISSUE_MESSAGE_MAX)}…` : message;
  return Object.freeze({
    severity: severity as ImportIssueSeverity,
    field: field ? field : null,
    code,
    message: text,
  });
}

function decodeRow(raw: unknown): RowResultView | null {
  if (!isRecord(raw)) return null;
  const { id, row_number, status, issues = [] } = raw;
  if (typeof id !== 'string' || !UUID_RE.test(id) || !isCount(row_number) || row_number < 1)
    return null;
  if (typeof status !== 'string' || !ROW_STATUSES.includes(status)) return null;
  if (!Array.isArray(issues)) return null;
  const decoded: RowIssueView[] = [];
  for (const issue of issues) {
    const view = decodeIssue(issue);
    if (!view) return null;
    decoded.push(view);
  }
  // Only these four fields leave the decoder: raw_data and normalized_data are never read.
  return Object.freeze({
    id,
    row_number,
    status: status as ImportRowStatus,
    issues: Object.freeze(decoded),
  });
}

/** ListImportRowsResponse, decoded strictly (D-B1c-4). */
export function decodeRowPage(body: unknown): RowPage | null {
  if (!isRecord(body) || body.success !== true || !Array.isArray(body.data)) return null;
  const meta = isRecord(body.meta) ? body.meta : null;
  if (!meta || typeof meta.correlation_id !== 'string') return null;
  const { total, page, limit } = meta;
  if (!isCount(total) || !isCount(page) || page < 1 || !isCount(limit) || limit < 1) return null;
  const rows: RowResultView[] = [];
  for (const raw of body.data) {
    const row = decodeRow(raw);
    if (!row) return null;
    rows.push(row);
  }
  return Object.freeze({ rows: Object.freeze(rows), total, page, limit });
}

/** The query of one rows request: status filter (omitted for all), page and page size. */
export function rowsQuery(filter: RowFilter, page: number): string {
  const params = new URLSearchParams();
  if (filter !== 'ALL') params.set('status', filter);
  params.set('page', String(page));
  params.set('limit', String(ROWS_PAGE_SIZE));
  return params.toString();
}

async function getDecoded<T>(path: string, token: string, decode: (body: unknown) => T | null) {
  const res = await request(path, { method: 'GET' }, token, ignoreStatus);
  const body = await readJson(res);
  if (res.status !== 200) throw toImportRequestError(res.status, body);
  const value = decode(body);
  if (!value) throw toImportRequestError(res.status, body, true);
  return value;
}

/** GET /imports/{id}; throws a safe ImportRequestError on any failure. */
export function fetchImportDetail(
  token: string,
  id: string,
  templateType: ImportTemplateType = 'branches'
): Promise<ImportDetailView> {
  return getDecoded(`/api/v1/imports/${encodeURIComponent(id)}`, token, (body) =>
    decodeImportDetail(body, templateType)
  );
}

/** GET /imports/{id}/rows; throws a safe ImportRequestError on any failure. */
export function fetchImportRows(
  token: string,
  id: string,
  filter: RowFilter,
  page: number
): Promise<RowPage> {
  const path = `/api/v1/imports/${encodeURIComponent(id)}/rows?${rowsQuery(filter, page)}`;
  return getDecoded(path, token, decodeRowPage);
}

/**
 * Stale-response guard (D-B1c-2, D-B1c-4): every request takes a ticket and only the latest
 * ticket may update the view; `cancel` (on unmount) makes every issued ticket stale.
 */
export function latestOnly() {
  let latest = 0;
  return {
    next: () => ++latest,
    isLatest: (ticket: number) => ticket === latest,
    cancel: () => {
      latest += 1;
    },
  };
}

/** The status note of an open import (D-B1c-2, Slice B1d). */
export function detailNote(
  detail: Pick<ImportDetailView, 'status' | 'error_rows'> &
    Partial<Pick<ImportDetailView, 'total_rows' | 'revision' | 'revisions'>>,
  templateType: ImportTemplateType = 'branches'
): string {
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  switch (detail.status) {
    case 'UPLOADED':
    case 'VALIDATING':
      return 'Hệ thống đang kiểm tra từng dòng. Bấm "Làm mới" để xem trạng thái mới nhất.';
    case 'BLOCKED':
      return `Có ${detail.error_rows} dòng lỗi chặn áp dụng. Chọn bộ lọc "Lỗi chặn" bên dưới để xem từng dòng, sửa tệp rồi tải lên lại; chưa có ${label} nào thay đổi.`;
    case 'STAGED': {
      const hasNewer =
        detail.revision !== undefined &&
        detail.revisions?.some((rev) => rev.revision > detail.revision!);
      if (hasNewer) {
        return 'Phiên bản này không còn là phiên bản mới nhất nên không thể áp dụng; chỉ phiên bản mới nhất mới được phép áp dụng.';
      }
      if (detail.total_rows === 0) {
        return `Tệp không có dòng dữ liệu ${label} để áp dụng; chưa có ${label} nào thay đổi.`;
      }
      if (templateType === 'warehouses')
        return 'Tệp kho hàng đã kiểm tra xong. Xem kết quả từng dòng bên dưới.';
      return 'Tệp hợp lệ và sẵn sàng áp dụng. Kiểm tra kết quả từng dòng trước khi bấm "Áp dụng phiên bản này"; chưa có chi nhánh nào thay đổi.';
    }
    case 'PROMOTED':
      return `Phiên bản này đã được áp dụng vào danh sách ${label} của cửa hàng.`;
    case 'SUPERSEDED':
      return 'Phiên bản này trước đây đã được áp dụng và nay đã bị thay thế bởi phiên bản mới hơn.';
    case 'FAILED':
      return `Xử lý tệp thất bại; chưa có ${label} nào thay đổi. Sửa nội dung tệp rồi tải lên tệp đã sửa.`;
    default:
      return 'Lượt nhập này không còn ở trạng thái chờ áp dụng.';
  }
}

/** Safe client text for a failed detail or rows read (D-B1c-5): never server text. */
export function detailErrorMessage(error: ImportRequestError, what: string): string {
  if (error.status === 404) return `Không tìm thấy lượt nhập này nên chưa ${what}.`;
  return historyErrorMessage(error, what);
}
