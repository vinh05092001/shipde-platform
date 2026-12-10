import type { ImportTemplateType } from '@shipde/contracts';
import {
  CORRELATION_ID_RE,
  isCount,
  isDateTime,
  isRecord,
  readJson,
  request,
  toImportRequestError,
  UUID_RE,
} from './api';
import type { ImportDetailView } from './detail-api';
import { IMPORT_TEMPLATE_LABEL, type ImportRequestError } from './import-state';

/** Strictly decoded 200 answer from POST /api/v1/imports/{id}/promote (OpenAPI PromoteImportResponse). */
export interface PromoteImportResult {
  readonly id: string;
  readonly status: 'PROMOTED';
  readonly promoted_rows_count: number;
  readonly promoted_at: string;
  readonly superseded_revisions_count: number;
  readonly correlationId?: string;
}

export type PromoteErrorKind =
  | 'session'
  | 'forbidden'
  | 'capability_off'
  | 'scope_unauthorized'
  | 'already_promoted'
  | 'revision_not_latest'
  | 'not_eligible'
  | 'blocked'
  | 'not_found'
  | 'conflict'
  | 'uncertain';

/** Safe projection of a promotion failure; never carries server message text. */
export interface PromoteRequestError extends ImportRequestError {
  readonly kind: PromoteErrorKind;
  /** Positive integer row numbers from SCOPE_UNAUTHORIZED `rows[N].scope_identifier` fields. */
  readonly scopeDeniedRows: readonly number[];
}

const SCOPE_ROW_FIELD = /^rows\[([1-9]\d{0,6})\]\.scope_identifier$/;
const MAX_SHOWN_SCOPE_ROWS = 10;
const ignoreStatus = () => {};

/** True when no revision in the detail DTO has a higher revision number than `detail.revision`. */
export function isLatestImportRevision(
  detail: Pick<ImportDetailView, 'revision' | 'revisions'>
): boolean {
  return !detail.revisions.some((rev) => rev.revision > detail.revision);
}

/** True when the selected revision is eligible for explicit promotion. */
export function canPromoteImport(
  detail: Pick<ImportDetailView, 'status' | 'error_rows' | 'total_rows' | 'revision' | 'revisions'>
): boolean {
  return (
    detail.status === 'STAGED' &&
    detail.error_rows === 0 &&
    detail.total_rows > 0 &&
    isLatestImportRevision(detail)
  );
}

/** Strict PromoteImportResponse decoder; any off-contract field returns null (uncertain outcome). */
export function decodePromoteResult(expectedId: string, body: unknown): PromoteImportResult | null {
  if (!isRecord(body) || body.success !== true) return null;
  if (!isRecord(body.meta) || typeof body.meta.correlation_id !== 'string') return null;
  const data = body.data;
  if (!isRecord(data)) return null;
  if (
    typeof data.id !== 'string' ||
    !UUID_RE.test(data.id) ||
    data.id.toLowerCase() !== expectedId.toLowerCase()
  )
    return null;
  if (data.status !== 'PROMOTED') return null;
  if (!isCount(data.promoted_rows_count) || !isCount(data.superseded_revisions_count)) return null;
  if (!isDateTime(data.promoted_at)) return null;
  const corr = body.meta.correlation_id;
  return Object.freeze({
    id: data.id,
    status: 'PROMOTED',
    promoted_rows_count: data.promoted_rows_count,
    promoted_at: data.promoted_at,
    superseded_revisions_count: data.superseded_revisions_count,
    correlationId: CORRELATION_ID_RE.test(corr) ? corr : undefined,
  });
}

function extractScopeDeniedRows(body: unknown): readonly number[] {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;
  const fields = error && Array.isArray(error.fields) ? error.fields : [];
  const rows = new Set<number>();
  for (const entry of fields) {
    if (!isRecord(entry) || typeof entry.field !== 'string') continue;
    const match = SCOPE_ROW_FIELD.exec(entry.field);
    if (!match) continue;
    const rowNumber = Number(match[1]);
    if (Number.isSafeInteger(rowNumber) && rowNumber >= 1) rows.add(rowNumber);
  }
  return Object.freeze([...rows].sort((a, b) => a - b));
}

function classifyPromoteError(
  status: number | undefined,
  code: string | undefined,
  malformed: boolean
): PromoteErrorKind {
  if (malformed) return 'uncertain';
  if (status === 401) return 'session';
  if (status === 403 && code === 'CAPABILITY_DISABLED') return 'capability_off';
  if (status === 403) return code === 'SCOPE_UNAUTHORIZED' ? 'scope_unauthorized' : 'forbidden';
  if (status === 400) {
    if (code === 'IMPORT_ALREADY_PROMOTED') return 'already_promoted';
    if (code === 'REVISION_NOT_LATEST') return 'revision_not_latest';
    if (code === 'IMPORT_NOT_ELIGIBLE') return 'not_eligible';
    return 'blocked';
  }
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  return 'uncertain';
}

/** Projects a promotion failure into a safe PromoteRequestError (never server message text). */
export function toPromoteRequestError(
  status: number | undefined,
  body: unknown,
  malformed = false
): PromoteRequestError {
  const base = toImportRequestError(status, body, malformed);
  const kind = classifyPromoteError(status, base.code, malformed);
  const scopeDeniedRows =
    kind === 'scope_unauthorized' ? extractScopeDeniedRows(body) : Object.freeze([]);
  return Object.freeze({ ...base, kind, scopeDeniedRows });
}

export function asPromoteRequestError(value: unknown): PromoteRequestError {
  if (isRecord(value) && value.isImportRequestError === true && typeof value.kind === 'string') {
    return value as unknown as PromoteRequestError;
  }
  return toPromoteRequestError(undefined, null);
}

/**
 * POST /api/v1/imports/{id}/promote with bearer token.
 * Only a strictly decoded 200 succeeds; an off-contract 2xx throws an `uncertain` error because
 * the server may have committed the promotion.
 */
export async function promoteImport(token: string, id: string): Promise<PromoteImportResult> {
  const res = await request(
    `/api/v1/imports/${encodeURIComponent(id)}/promote`,
    { method: 'POST' },
    token,
    ignoreStatus
  );
  const body = await readJson(res);
  if (res.status === 200) {
    const decoded = decodePromoteResult(id, body);
    if (!decoded) throw toPromoteRequestError(res.status, body, true);
    return decoded;
  }
  throw toPromoteRequestError(res.status, body, res.ok);
}

/** Rejections that indicate the revision state changed on the server, so detail/history should refresh. */
export function shouldRefreshAfterPromoteError(error: PromoteRequestError): boolean {
  return (
    error.kind === 'already_promoted' ||
    error.kind === 'revision_not_latest' ||
    error.kind === 'not_eligible' ||
    error.kind === 'blocked'
  );
}

/** Safe Vietnamese operational copy for promotion failures; never echoes backend text. */
export function promoteErrorCopy(
  error: PromoteRequestError,
  templateType: ImportTemplateType = 'branches'
): { title: string; detail: string } {
  const label = IMPORT_TEMPLATE_LABEL[templateType];
  switch (error.kind) {
    case 'scope_unauthorized': {
      const shown = error.scopeDeniedRows.slice(0, MAX_SHOWN_SCOPE_ROWS);
      const extra = error.scopeDeniedRows.length - shown.length;
      const rowList =
        shown.length > 0
          ? `Các dòng ngoài phạm vi: dòng ${shown.join(', ')}${extra > 0 ? ` (và ${extra} dòng khác)` : ''}. `
          : `Một hoặc nhiều dòng (hoặc ${label} mặc định bị thay thế) nằm ngoài phạm vi ${label} được cấp. `;
      return {
        title: `Không thể áp dụng: có dòng nằm ngoài phạm vi ${label} được cấp`,
        detail: `${rowList}Chưa có ${label} nào thay đổi; hãy kiểm tra phạm vi ${label} hoặc liên hệ chủ shop.`,
      };
    }
    case 'already_promoted':
      return {
        title: 'Phiên bản này đã được áp dụng trước đó',
        detail: 'Hệ thống không áp dụng trùng lặp; chi tiết và lịch sử đã được làm mới.',
      };
    case 'revision_not_latest':
      return {
        title: 'Không thể áp dụng vì đã có phiên bản mới hơn',
        detail: `Chỉ phiên bản mới nhất của danh sách ${label} mới được phép áp dụng. Chưa có ${label} nào thay đổi.`,
      };
    case 'not_eligible':
      return {
        title: 'Phiên bản này không còn ở trạng thái sẵn sàng áp dụng',
        detail: `Chưa có ${label} nào thay đổi. Hãy xem trạng thái mới nhất của lượt nhập.`,
      };
    case 'blocked':
      return {
        title: `Phiên bản bị chặn áp dụng do dữ liệu hoặc quy tắc ${label} không hợp lệ`,
        detail: `Chưa có ${label} nào thay đổi. Kiểm tra kết quả từng dòng, ${label} mặc định hoặc giới hạn số dòng rồi tải lên tệp đã sửa.`,
      };
    case 'not_found':
      return {
        title: 'Không tìm thấy lượt nhập này trong cửa hàng',
        detail: `Chưa có ${label} nào thay đổi. Hãy làm mới lại lịch sử nhập.`,
      };
    case 'conflict':
      return {
        title: 'Máy chủ đang xử lý xung đột đồng thời (HTTP 409)',
        detail: `Chưa có ${label} nào thay đổi. Bạn có thể bấm "Thử lại áp dụng" để gửi lại.`,
      };
    default:
      return {
        title: 'Chưa xác định được phiên bản đã được áp dụng hay chưa',
        detail:
          'Yêu cầu áp dụng bị gián đoạn hoặc phản hồi máy chủ không hợp lệ. Phiên bản có thể đã được áp dụng hoặc chưa thay đổi; hãy bấm "Kiểm tra lại trạng thái" trước khi thử lại.',
      };
  }
}
