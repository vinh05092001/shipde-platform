import type { ConflictCode, IssueFailureKind, IssueType } from './issue-cases-api';

export const ISSUE_LABEL: Record<IssueType, string> = {
  MISSING_ITEM: 'Thiếu hàng',
  WRONG_ITEM: 'Sai hàng',
  DAMAGED: 'Hàng hư hỏng',
};

export const DISCREPANCY_LABEL: Record<string, string> = {
  OPEN: 'Đang mở',
  CONFIRMED: 'Đã xác nhận',
  DISPUTED: 'Đang tranh chấp',
  WAIVED: 'Đã bỏ qua',
  CARRIED_FORWARD: 'Chuyển kỳ sau',
  RESOLVED: 'Đã xử lý',
};

/** Our own copy per failure kind; server messages are never shown (D14). */
export const FAILURE_TEXT: Record<IssueFailureKind, string> = {
  session: 'Phiên đăng nhập đã hết hạn.',
  session_changed: 'Phiên đăng nhập đã thay đổi ở thẻ khác. Kết quả cũ không được hiển thị.',
  forbidden:
    'Bạn không có quyền xem hoặc mở trường hợp cho hồ sơ hàng hoàn này, hoặc hồ sơ nằm ngoài kho/chi nhánh được giao (403).',
  not_found: 'Không tìm thấy hồ sơ hàng hoàn này trong cửa hàng của bạn.',
  conflict: 'Không mở được trường hợp (409). Chưa ghi gì.',
  rejected: 'Máy chủ từ chối yêu cầu. Chưa ghi gì.',
  unavailable: 'Chưa nhận được kết quả hợp lệ từ máy chủ.',
};

/** What is missing for each known 409 (D15); nothing was written. */
export const CONFLICT_TEXT: Record<ConflictCode, string> = {
  RETURN_NOT_RECEIVED: 'Hàng hoàn chưa được xác nhận nhận về kho. Xác nhận nhận hàng trước.',
  WAYBILL_MISSING: 'Hồ sơ hàng hoàn chưa có mã vận đơn. Bổ sung mã vận đơn trước.',
  EVIDENCE_REQUIRED:
    'Chưa có ảnh bằng chứng nào trong phạm vi của bạn. Chọn mục thêm bằng chứng để tải ảnh của kiện hoàn.',
  ISSUE_CASE_CONFLICT: 'Một yêu cầu khác vừa mở trường hợp này. Gửi lại để xem trường hợp đã lưu.',
};

export const vnd = (amount: number) => `${amount.toLocaleString('vi-VN')} ₫`;
export const bytes = (size: number) => `${size.toLocaleString('vi-VN')} byte`;
