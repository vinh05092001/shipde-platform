import type { ReadFailureKind } from './statement-reads-api';

/** D37: fixed text per read failure; server text is never shown. */
export const READ_FAILURE_TITLE: Record<ReadFailureKind, string> = {
  session: 'Phiên đăng nhập đã hết hạn',
  forbidden: 'Không có quyền xem bảng kê hãng',
  'not-found': 'Không tìm thấy bảng kê',
  invalid: 'Không đọc được lịch sử bảng kê',
  unknown: 'Chưa tải được dữ liệu',
};

export const READ_FAILURE_TEXT: Record<Exclude<ReadFailureKind, 'invalid'>, string> = {
  session: 'Đăng nhập lại để tiếp tục xem bảng kê.',
  forbidden: 'Liên hệ chủ cửa hàng để được cấp quyền xem bảng kê hãng.',
  'not-found':
    'Bảng kê này không có hoặc nằm ngoài phạm vi tài khoản hãng của bạn. Mở lại từ danh sách.',
  unknown: 'Máy chủ chưa trả lời rõ ràng. Đọc lại an toàn: thao tác xem không thay đổi dữ liệu.',
};

const READ_FIELD_CODES: Record<string, string> = {
  'carrier_account_id:NOT_FOUND':
    'Không tìm thấy tài khoản hãng này trong phạm vi của bạn. Kiểm tra lại mã tài khoản.',
  'carrier_account_id:INVALID_FORMAT': 'Mã tài khoản hãng không đúng định dạng.',
  'cursor:INVALID_CURSOR': 'Trang tiếp theo không còn dùng được. Tải lại từ trang đầu.',
};
export function readFieldMessages(fields: string[]): string[] {
  const known = [...new Set(fields.flatMap((f) => READ_FIELD_CODES[f] ?? []))];
  return known.length ? known : ['Yêu cầu xem không hợp lệ. Tải lại từ trang đầu.'];
}
export const isStaleCursor = (fields: string[]) => fields.includes('cursor:INVALID_CURSOR');

const TIME = new Intl.DateTimeFormat('vi-VN', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Ho_Chi_Minh',
});
export const shortTime = (iso: string) => TIME.format(new Date(iso));
