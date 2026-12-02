import type {
  ImportIssueSeverity,
  ImportRowIssue,
  ImportRowStatus,
  ImportStatus,
  ImportSummary,
  UploadImportInput,
} from '@shipde/contracts';

export type BadgeTone = 'ok' | 'warn' | 'risk' | 'info';

export interface StatusDisplay {
  readonly label: string;
  readonly tone: BadgeTone;
}

export interface ImportErrorField {
  readonly field: string;
  readonly code: string;
}

export interface ImportRequestError {
  readonly isImportRequestError: true;
  readonly status?: number;
  readonly code?: string;
  readonly nextAction?: string;
  readonly correlationId?: string;
  readonly fields: readonly ImportErrorField[];
  readonly malformed?: boolean;
}

export interface SafeImportRow {
  readonly id: string;
  readonly import_id: string;
  readonly row_number: number;
  readonly status: ImportRowStatus;
  readonly scope_identifier: string | null;
  readonly issues: readonly ImportRowIssue[];
  readonly created_at: string;
}

export interface SafeImportDetail {
  readonly import: ImportSummary;
  readonly revisions: readonly ImportSummary[];
}

export type UploadBranchBody = Required<
  Pick<UploadImportInput, 'template_type' | 'file_name' | 'mime_type' | 'file_base64'>
>;

export interface FrozenUploadCommand {
  readonly idempotencyKey: string;
  readonly body: Readonly<UploadBranchBody>;
}

export type RowStatusFilter = '' | ImportRowStatus;

export const IMPORT_LIST_LIMIT = 20;
export const IMPORT_ROWS_LIMIT = 50;

export const IMPORT_STATUS_META: Record<ImportStatus, StatusDisplay> = {
  UPLOADED: { label: 'Đã tải lên', tone: 'info' },
  VALIDATING: { label: 'Đang kiểm tra', tone: 'warn' },
  STAGED: { label: 'Sẵn sàng áp dụng', tone: 'ok' },
  BLOCKED: { label: 'Bị chặn do lỗi', tone: 'risk' },
  PROMOTED: { label: 'Đã áp dụng', tone: 'ok' },
  SUPERSEDED: { label: 'Đã thay thế', tone: 'info' },
  FAILED: { label: 'Xử lý thất bại', tone: 'risk' },
};

export const IMPORT_ROW_STATUS_META: Record<ImportRowStatus, StatusDisplay> = {
  VALID: { label: 'Hợp lệ', tone: 'ok' },
  ERROR: { label: 'Lỗi', tone: 'risk' },
  WARNING: { label: 'Cảnh báo', tone: 'warn' },
};

export const ISSUE_SEVERITY_META: Record<ImportIssueSeverity, StatusDisplay> = {
  BLOCKING: { label: 'Chặn áp dụng', tone: 'risk' },
  WARNING: { label: 'Cảnh báo', tone: 'warn' },
};

export function getImportStatusDisplay(status: string): StatusDisplay {
  if (status in IMPORT_STATUS_META) {
    return IMPORT_STATUS_META[status as ImportStatus];
  }
  return { label: 'Không xác định', tone: 'info' };
}

export function getRowStatusDisplay(status: string): StatusDisplay {
  if (status in IMPORT_ROW_STATUS_META) {
    return IMPORT_ROW_STATUS_META[status as ImportRowStatus];
  }
  return { label: 'Không xác định', tone: 'info' };
}

export function getIssueSeverityDisplay(severity: string): StatusDisplay {
  if (severity in ISSUE_SEVERITY_META) {
    return ISSUE_SEVERITY_META[severity as ImportIssueSeverity];
  }
  return { label: 'Cảnh báo', tone: 'warn' };
}

export function isPendingImportStatus(status: string): boolean {
  return status === 'UPLOADED' || status === 'VALIDATING';
}

export function shortenHash(hash: string): string {
  const clean = hash.trim();
  if (clean.length <= 16) return clean;
  return `${clean.slice(0, 8)}…${clean.slice(-8)}`;
}

export function formatImportTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('vi-VN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function validateSelectedCsvFile(file: { name: string; size: number }): string | null {
  const trimmedName = file.name.trim();
  if (!trimmedName.toLowerCase().endsWith('.csv')) {
    return 'Chỉ chấp nhận tệp CSV có phần mở rộng .csv.';
  }
  if (trimmedName.length > 255) {
    return 'Tên tệp tối đa 255 ký tự. Hãy đổi tên tệp ngắn hơn rồi chọn lại.';
  }
  if (file.size <= 0) {
    return 'Tệp CSV đang trống. Vui lòng chọn tệp có dữ liệu.';
  }
  return null;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

export interface IdempotencyCrypto {
  readonly randomUUID?: () => string;
  readonly getRandomValues: (array: Uint8Array) => Uint8Array;
}

export function newIdempotencyKey(cryptoImpl: IdempotencyCrypto = globalThis.crypto): string {
  if (typeof cryptoImpl.randomUUID === 'function') {
    return cryptoImpl.randomUUID();
  }
  const bytes = new Uint8Array(16);
  cryptoImpl.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createFrozenUploadCommand(
  fileName: string,
  fileBase64: string,
  idempotencyKey: string
): FrozenUploadCommand {
  const body: Readonly<UploadBranchBody> = Object.freeze({
    template_type: 'branches',
    file_name: fileName.trim(),
    mime_type: 'text/csv',
    file_base64: fileBase64,
  });
  return Object.freeze({ idempotencyKey, body });
}

const SAFE_400_CODE_MESSAGES: Record<string, string> = {
  INVALID_FILE_TYPE: 'Định dạng tệp không được hỗ trợ. Chỉ chấp nhận tệp CSV có đuôi .csv.',
  FILE_TOO_LARGE: 'Dung lượng tệp vượt quá giới hạn cho phép. Hãy giảm kích thước tệp rồi tải lại.',
  MALWARE_DETECTED:
    'Tệp không vượt qua kiểm tra an toàn nên đã bị từ chối. Không có dữ liệu nào được lưu.',
  MISSING_FILE_CONTENT: 'Thiếu nội dung tệp CSV. Hãy chọn lại tệp rồi tải lên.',
  EMPTY_FILE: 'Tệp CSV không có dữ liệu. Kiểm tra lại tệp rồi tải lên.',
  INVALID_BASE64: 'Dữ liệu tệp không hợp lệ. Hãy chọn lại tệp CSV từ máy tính.',
  TOO_LONG: 'Tên tệp hoặc thông tin định dạng vượt quá độ dài cho phép.',
  INVALID_LENGTH: 'Khóa yêu cầu không hợp lệ. Hãy chọn lại tệp CSV để thử lại.',
  INVALID_ENUM: 'Loại mẫu nhập không hợp lệ. Màn hình này chỉ hỗ trợ mẫu chi nhánh (branches).',
  REQUIRED: 'Thiếu thông tin bắt buộc khi tải tệp lên. Hãy chọn lại tệp CSV.',
};

export function mapUploadErrorMessage(error: ImportRequestError): string {
  if (error.status === 401) {
    return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại trước khi tải tệp lên.';
  }
  if (error.status === 403) {
    return 'Bạn chưa có quyền iam:shop_config để tải lên tệp nhập chi nhánh. Liên hệ chủ shop để được cấp quyền.';
  }
  if (error.status === 409) {
    if (error.code === 'IDEMPOTENCY_CONFLICT') {
      return 'Yêu cầu bị xung đột khóa bất biến (IDEMPOTENCY_CONFLICT). Không có dữ liệu mới nào được ghi; hãy chọn lại tệp CSV để tạo lượt tải mới.';
    }
    return 'Xảy ra xung đột khi tải tệp lên. Không có dữ liệu mới nào được ghi; hãy chọn lại tệp CSV rồi thử lại.';
  }
  if (error.status === 503) {
    if (error.code === 'MALWARE_SCANNER_UNAVAILABLE') {
      return 'Dịch vụ kiểm tra mã độc tạm thời không sẵn sàng. Tệp chưa được tiếp nhận và không có dữ liệu nào được lưu. Vui lòng thử lại sau.';
    }
    return 'Hệ thống tạm thời gián đoạn. Tệp chưa được tiếp nhận và không có dữ liệu nào thay đổi. Vui lòng thử lại.';
  }
  if (error.status === 400) {
    if (error.code && error.code in SAFE_400_CODE_MESSAGES) {
      return SAFE_400_CODE_MESSAGES[error.code];
    }
    for (const entry of error.fields) {
      if (entry.code in SAFE_400_CODE_MESSAGES) {
        return SAFE_400_CODE_MESSAGES[entry.code];
      }
    }
    return 'Tệp tải lên chưa hợp lệ. Không có dữ liệu nào được lưu; kiểm tra định dạng .csv rồi thử lại.';
  }
  return 'Không thể tải tệp lên lúc này. Không có dữ liệu nào bị thay đổi. Vui lòng thử lại.';
}

export function mapRequestErrorMessage(
  error: ImportRequestError,
  context: 'list' | 'template' | 'detail' | 'rows'
): string {
  if (error.status === 401) {
    return 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại để tiếp tục.';
  }
  if (error.status === 403) {
    return 'Bạn chưa có quyền iam:shop_config để truy cập tính năng nhập chi nhánh. Liên hệ chủ shop để được cấp quyền.';
  }
  if (error.status === 404 && (context === 'detail' || context === 'rows')) {
    return 'Không tìm thấy phiên bản nhập dữ liệu này trong cửa hàng hiện tại. Không có dữ liệu nào bị thay đổi.';
  }
  switch (context) {
    case 'list':
      return 'Không thể tải danh sách lượt nhập chi nhánh. Không có dữ liệu nào bị thay đổi; hãy thử tải lại.';
    case 'template':
      return 'Không thể tải tệp mẫu chi nhánh (.csv). Không có dữ liệu nào bị thay đổi; hãy thử lại.';
    case 'detail':
      return 'Không thể tải chi tiết lượt nhập. Không có dữ liệu nào bị thay đổi; hãy thử lại.';
    case 'rows':
      return 'Không thể tải kết quả kiểm tra từng dòng. Không có dữ liệu nào bị thay đổi; hãy thử lại.';
  }
}

export function canRetryUploadError(error: ImportRequestError): boolean {
  return (
    error.status === undefined ||
    error.status === 503 ||
    error.status >= 500 ||
    Boolean(error.malformed)
  );
}

export interface StaleGuard {
  next(): number;
  isLatest(sequence: number): boolean;
  invalidate(): void;
}

export function createStaleGuard(): StaleGuard {
  let latest = 0;
  return {
    next() {
      latest += 1;
      return latest;
    },
    isLatest(sequence: number) {
      return sequence === latest;
    },
    invalidate() {
      latest += 1;
    },
  };
}
