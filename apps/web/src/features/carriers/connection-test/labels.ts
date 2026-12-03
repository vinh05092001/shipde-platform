import type { FailureKind, TestResult } from './api';

/** Accounts the A1 route can test: GHN only, and only TESTING or ACTIVE (FEAT-CAR-04 D5). */
export const TESTABLE_STATUSES = ['TESTING', 'ACTIVE'];

const ACCOUNT_STATUS: Record<string, string> = {
  TESTING: 'Đang chờ xác minh',
  ACTIVE: 'Đang hoạt động',
  INVALID: 'Không hợp lệ',
};
export const accountStatusLabel = (status: string) => ACCOUNT_STATUS[status] ?? 'Trạng thái khác';

export const CAPABILITY_LABEL: Record<TestResult['capabilities'][number], string> = {
  AUTHENTICATE: 'Xác thực',
  SHOP_ACCESS: 'Truy cập cửa hàng đã khai báo',
};

/** The cause only; the account state line comes from the recorded result, never assumed. */
export const ERROR_LABEL: Record<NonNullable<TestResult['error_code']>, string> = {
  CARRIER_AUTH_REQUIRED: 'Hãng từ chối thông tin xác thực đã lưu. Cần nhập thông tin xác thực mới.',
  CARRIER_SHOP_NOT_GRANTED:
    'Token hợp lệ nhưng không truy cập được cửa hàng đã khai báo với hãng. Kiểm tra mã cửa hàng.',
  CARRIER_SHOP_UNVERIFIED:
    'Đã xác thực, nhưng chưa tìm thấy cửa hàng đã khai báo trong các trang đã đọc. Chưa đủ để kết luận.',
  CARRIER_RATE_LIMITED: 'Hãng đang giới hạn tần suất gọi. Tài khoản không bị đánh giá là lỗi.',
  CARRIER_TIMEOUT: 'Hãng không phản hồi kịp thời. Tài khoản không bị đánh giá là lỗi.',
  CARRIER_UNAVAILABLE: 'Hãng tạm thời không truy cập được. Tài khoản không bị đánh giá là lỗi.',
  CARRIER_RESPONSE_INVALID: 'Phản hồi của hãng không đọc được. Tài khoản không bị đánh giá là lỗi.',
};

export const FAILURE_LABEL: Record<FailureKind, string> = {
  expired: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại rồi kiểm tra lại.',
  forbidden:
    'Bạn không có quyền kiểm tra kết nối tài khoản hãng. Liên hệ chủ cửa hàng để được cấp quyền.',
  rejected: 'Yêu cầu kiểm tra không hợp lệ nên chưa được gửi. Tải lại trang rồi thử lại.',
  not_found: 'Không tìm thấy tài khoản này trong phạm vi của bạn. Danh sách đã được tải lại.',
  state_conflict:
    'Tài khoản không còn ở trạng thái có thể kiểm tra. Danh sách đã được tải lại; cần cập nhật thông tin xác thực trước.',
  key_conflict: 'Mã yêu cầu đã dùng cho lệnh khác. Bấm kiểm tra lại để gửi yêu cầu mới.',
  rate_limited: 'Tài khoản vừa được kiểm tra. Chưa có gì được ghi nhận cho lần bấm này.',
  not_configured:
    'Môi trường của tài khoản chưa được cấu hình để kiểm tra kết nối. Không có gì được ghi nhận.',
  unavailable:
    'Chưa nhận được kết quả. Lần kiểm tra có thể đã được ghi nhận; bấm Thử lại để lấy đúng kết quả của lần này.',
};

const TIME = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});
export const checkedAtLabel = (iso: string | null) => (iso ? TIME.format(new Date(iso)) : null);
