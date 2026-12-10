import type {
  ImportStatus,
  ImportSummary,
  ImportTemplateType,
  UploadImportInput,
} from '@shipde/contracts';
import type { CapabilityOff } from '@/features/shop-entitlements/capability-off';

export const IMPORT_TEMPLATE_LABEL: Record<ImportTemplateType, string> = {
  branches: 'chi nhánh',
  warehouses: 'kho hàng',
};

/** Safe projection of a canonical error: never the server's message or echoed values. */
export interface ImportRequestError {
  readonly isImportRequestError: true;
  /** undefined: the request never got an HTTP status line (network failure). */
  readonly status?: number;
  readonly code?: string;
  readonly fieldCodes: readonly string[];
  readonly correlationId?: string;
  readonly malformed?: boolean;
  /** FEAT-ADM-06: a 403 CAPABILITY_DISABLED body (BULK_IMPORT switched off by Ship Dễ). */
  readonly capability?: CapabilityOff;
}

type ResultField = 'file_name' | 'status' | 'revision' | 'total_rows' | 'valid_rows';
/** The validation-result fields this slice renders, decoded from ImportSummary. */
export type ImportResult = Readonly<
  Pick<ImportSummary, ResultField | 'error_rows' | 'warning_rows'>
>;

export type UploadBranchBody = Required<
  Pick<UploadImportInput, 'template_type' | 'file_name' | 'mime_type' | 'file_base64'>
>;

/** The signed-in session a command belongs to: the bearer token and the merchant id. */
export interface UploadOwner {
  readonly token: string;
  readonly merchantId: string;
}

export interface FrozenUploadCommand {
  readonly idempotencyKey: string;
  readonly body: Readonly<UploadBranchBody>;
  /** Sent only with this token, and only while this owner is still the signed-in session. */
  readonly owner: UploadOwner | null;
}

export const IMPORT_STATUS_META: Record<ImportStatus, { label: string; badge: string }> = {
  UPLOADED: { label: 'Đã tải lên', badge: 'badge-info' },
  VALIDATING: { label: 'Đang kiểm tra', badge: 'badge-warn' },
  STAGED: { label: 'Sẵn sàng áp dụng', badge: 'badge-ok' },
  BLOCKED: { label: 'Bị chặn do lỗi', badge: 'badge-risk' },
  PROMOTED: { label: 'Đã áp dụng', badge: 'badge-ok' },
  SUPERSEDED: { label: 'Đã thay thế', badge: 'badge-info' },
  FAILED: { label: 'Xử lý thất bại', badge: 'badge-risk' },
};

export function validateSelectedCsvFile(file: { name: string; size: number }): string | null {
  const name = file.name.trim();
  if (!name.toLowerCase().endsWith('.csv')) return 'Chỉ chấp nhận tệp CSV có phần mở rộng .csv.';
  if (file.size <= 0) return 'Tệp CSV đang trống. Vui lòng chọn tệp có dữ liệu.';
  return null;
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

export interface IdempotencyCrypto {
  readonly randomUUID?: () => string;
  readonly getRandomValues: (array: Uint8Array) => Uint8Array;
}

/** randomUUID needs a secure context; plain-HTTP deployments fall back to RFC 4122 v4. */
export function newIdempotencyKey(cryptoImpl: IdempotencyCrypto = globalThis.crypto): string {
  if (typeof cryptoImpl.randomUUID === 'function') return cryptoImpl.randomUUID();
  const bytes = cryptoImpl.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function createFrozenUploadCommand(
  fileName: string,
  fileBase64: string,
  idempotencyKey: string,
  owner: UploadOwner | null,
  templateType: ImportTemplateType = 'branches'
): FrozenUploadCommand {
  const body: UploadBranchBody = Object.freeze({
    template_type: templateType,
    file_name: fileName.trim(),
    mime_type: 'text/csv',
    file_base64: fileBase64,
  });
  return Object.freeze({ idempotencyKey, body, owner: owner && Object.freeze({ ...owner }) });
}

/** Only a 400 or 409 settles a create; any other outcome may have been applied, so retry. */
export function settlesUpload(error: ImportRequestError): boolean {
  return error.status === 400 || error.status === 409;
}

const UPLOAD_400_MESSAGES: Record<string, string> = {
  INVALID_FILE_TYPE: 'Định dạng tệp không được hỗ trợ. Chỉ chấp nhận tệp CSV có đuôi .csv.',
  FILE_TOO_LARGE: 'Dung lượng tệp vượt quá giới hạn cho phép. Hãy giảm kích thước tệp rồi tải lại.',
  MALWARE_DETECTED: 'Tệp không vượt qua kiểm tra an toàn nên đã bị từ chối.',
  EMPTY_FILE: 'Tệp CSV không có dữ liệu. Kiểm tra lại tệp rồi tải lên.',
};

const NOT_SAVED = 'Không có dữ liệu nào được lưu.';
const RETRY_SAME = 'Bấm "Thử lại" để gửi lại đúng yêu cầu này.';

export function uploadErrorMessage(error: ImportRequestError): string {
  if (error.status === 400) {
    const code = [error.code, ...error.fieldCodes].find((c) => c && c in UPLOAD_400_MESSAGES);
    const detail = code ? UPLOAD_400_MESSAGES[code] : 'Tệp tải lên chưa hợp lệ.';
    return `${detail} ${NOT_SAVED} Chọn lại tệp để tải lên lượt mới.`;
  }
  if (error.status === 409) {
    return `Yêu cầu tải lên bị xung đột. ${NOT_SAVED} Chọn lại tệp CSV để tạo lượt tải mới.`;
  }
  if (error.status === 503 && error.code === 'MALWARE_SCANNER_UNAVAILABLE') {
    return `Dịch vụ kiểm tra mã độc tạm thời không sẵn sàng; tệp chưa được tiếp nhận. ${RETRY_SAME}`;
  }
  return `Chưa xác định được kết quả tải lên. ${RETRY_SAME}`;
}
