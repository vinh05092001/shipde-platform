import type { BatchProblem, IngestFailure, IngestRow, IngestSource } from './ingestion-api';
import type { FileIngestFailure } from './ingestion-file-api';
import type { HistoryFailure } from './ingestion-history-api';
import type { OrderFailure } from './order-view-api';

export const CHANNEL_LABEL: Record<'API' | 'FILE', string> = {
  API: 'API',
  FILE: 'Tệp nguồn',
};

export const SOURCE_LABEL: Record<IngestSource, string> = {
  PANCAKE: 'Pancake',
  HARAVAN: 'Haravan',
  SAPO: 'Sapo',
  KIOTVIET: 'KiotViet',
};

export const OUTCOME_LABEL: Record<IngestRow['outcome'], string> = {
  CREATED: 'Đã tạo đơn',
  REPLAYED: 'Đã có từ trước',
  REJECTED: 'Bị từ chối',
};

/** D22: known row error codes; any other code is shown as sent. */
export const ROW_CODE_LABEL: Record<string, string> = {
  VALIDATION_ERROR: 'Dữ liệu đơn không hợp lệ',
  SCOPE_FORBIDDEN: 'Kho gửi nằm ngoài phạm vi bạn được thao tác',
  IDEMPOTENCY_CONFLICT: 'Mã đơn nguồn đã nhận với nội dung khác',
  DUPLICATE_ORDER_CODE: 'Mã đơn đã dùng cho đơn khác của cửa hàng',
  SOURCE_ROW_CONFLICT: 'Số dòng tệp đã gắn với mã đơn nguồn khác',
};

export const BATCH_PROBLEM_TEXT: Record<BatchProblem, string> = {
  not_json: 'Nội dung không phải JSON hợp lệ. Chưa gửi gì.',
  no_rows:
    'Không tìm thấy dòng đơn nào (cần một mảng đơn, hoặc mảng nằm trong "orders"). Chưa gửi gì.',
  too_many: 'Một lần gửi tối đa 100 đơn. Hãy tách lô rồi gửi từng phần. Chưa gửi gì.',
  bad_row: 'Mỗi dòng phải là một đối tượng {external_order_id, order}. Chưa gửi gì.',
};

export const FAILURE_TEXT: Record<IngestFailure, [string, string]> = {
  expired: [
    'Phiên đăng nhập đã hết hạn',
    'Hãy đăng nhập lại rồi gửi lại lô đơn. Chưa có gì được ghi nhận từ lần gửi này.',
  ],
  forbidden: [
    'Bạn không có quyền nhận đơn (403)',
    'Cần quyền xem/tạo đơn nguồn (order:view_create). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  invalid: [
    'Lô đơn bị từ chối toàn bộ',
    'Không đơn nào được lưu. Sửa các trường dưới đây rồi gửi lại.',
  ],
  ingestion_conflict: [
    'Lô đơn trùng với một lô đang được xử lý',
    'Không đơn nào được lưu từ lần gửi này. Bấm Gửi lại: đơn đã tạo sẽ trả về là Đã có từ trước.',
  ],
  too_large: ['Lô đơn quá lớn', 'Không đơn nào được lưu. Hãy tách lô thành các phần nhỏ hơn.'],
  unavailable: [
    'Chưa rõ kết quả nhận đơn',
    'Không nhận được kết quả hợp lệ. Gửi lại an toàn: đơn đã tạo sẽ trả về là Đã có từ trước, không bị tạo hai lần.',
  ],
};

export const TONE_CLASS = {
  ok: 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)',
  warn: 'border-(--status-warn-border) bg-(--status-warn-bg) text-(--status-warn-text)',
  risk: 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)',
} as const;

export const OUTCOME_TONE: Record<IngestRow['outcome'], keyof typeof TONE_CLASS> = {
  CREATED: 'ok',
  REPLAYED: 'warn',
  REJECTED: 'risk',
};

/** D25: the in-place order's failure states; server messages are never shown. */
export const ORDER_FAILURE_TEXT: Record<OrderFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại để xem đơn.'],
  forbidden: [
    'Bạn không có quyền xem đơn (403)',
    'Cần quyền xem đơn nguồn (order:view). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: ['Không tìm thấy đơn', 'Đơn không tồn tại hoặc nằm ngoài phạm vi kho bạn được xem.'],
  unavailable: ['Chưa tải được đơn', 'Không nhận được dữ liệu đơn hợp lệ. Hãy thử lại.'],
};

/** D30: history list and batch detail failure states; server messages are never shown. */
export const HISTORY_FAILURE_TEXT: Record<HistoryFailure, [string, string]> = {
  expired: ['Phiên đăng nhập đã hết hạn', 'Hãy đăng nhập lại để xem lịch sử lô đơn.'],
  forbidden: [
    'Bạn không có quyền xem lịch sử nhận đơn (403)',
    'Cần quyền xem đơn nguồn (order:view). Liên hệ chủ cửa hàng để được cấp quyền.',
  ],
  not_found: ['Không tìm thấy lô đơn', 'Lô đơn không tồn tại hoặc nằm ngoài phạm vi bạn được xem.'],
  invalid: ['Tham số trang không hợp lệ', 'Hãy tải lại từ trang đầu tiên.'],
  unavailable: [
    'Chưa tải được lịch sử nhận đơn',
    'Không nhận được dữ liệu hợp lệ từ máy chủ. Hãy thử lại.',
  ],
};

/** FEAT-SRC-02 Slice B5: file-channel ingestion failure states. */
export const FILE_FAILURE_TEXT: Record<FileIngestFailure, [string, string]> = {
  ...FAILURE_TEXT,
  raw_import_not_found: [
    'Không tìm thấy tệp nguồn (404)',
    'Mã tệp nguồn không tồn tại, không thuộc loại SOURCE_ORDER hoặc không thuộc cửa hàng của bạn. Chưa có đơn nào được lưu.',
  ],
};
