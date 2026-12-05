import type { LinkFailure, LinkField, LinkSource } from './api';
import type { LoadFailure } from './useLinkContext';

export const SOURCE_LABEL: Record<LinkSource, string> = {
  CARRIER_PORTAL: 'Tạo trên cổng hãng',
  MANUAL: 'Tạo thủ công (điện thoại, quầy, giấy)',
};

/** Said while an earlier send's outcome is unknown: it may already be stored (D10d). */
export const UNSURE =
  'Chưa rõ lần gửi trước đã được ghi nhận hay chưa; mở lại bản nháp để kiểm tra trạng thái.';

export const FIELD_TEXT: Record<LinkField | 'waybill_taken' | 'account_not_usable', string> = {
  carrier_account_id: 'Chọn tài khoản hãng đã dùng để tạo vận đơn.',
  waybill_code:
    'Mã vận đơn gồm chữ, số, dấu chấm, gạch dưới, gạch ngang; không có khoảng trắng; tối đa 64 ký tự.',
  source: 'Chọn nơi đã tạo vận đơn.',
  waybill_taken: 'Mã vận đơn này đã thuộc một vận đơn khác của cửa hàng.',
  account_not_usable:
    'Bạn không được dùng tài khoản này cho kho gửi của đơn. Chọn tài khoản khác hoặc liên hệ chủ shop.',
};

export const FAILURE_TEXT: Record<LinkFailure, string> = {
  invalid: 'Thông tin liên kết chưa hợp lệ. Chưa có gì được liên kết.',
  expired: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để liên kết vận đơn.',
  forbidden:
    'Bạn không có quyền liên kết vận đơn cho bản nháp này (shipment:create_update, phạm vi ghi của đơn). Liên hệ chủ shop để được cấp quyền.',
  not_found: 'Không tìm thấy bản nháp vận đơn này trong phạm vi của bạn.',
  version_conflict:
    'Bản nháp vừa được lưu ở nơi khác nên chưa có gì được liên kết. Đã tải phiên bản mới nhất; kiểm tra rồi bấm "Liên kết vận đơn" lại.',
  waybill_taken: FIELD_TEXT.waybill_taken,
  already_linked: 'Bản nháp này đã được liên kết với một vận đơn khác.',
  not_editable:
    'Bản nháp không còn ở trạng thái nháp (đã gửi tạo vận đơn, đã liên kết hoặc đã hủy).',
  unknown:
    'Chưa nhận được kết quả liên kết; vận đơn có thể đã được liên kết. Bấm "Thử lại" để gửi lại đúng thông tin này, hệ thống không liên kết hai lần.',
};

export const LOAD_TEXT: Record<LoadFailure, string> = {
  expired: FAILURE_TEXT.expired,
  forbidden: FAILURE_TEXT.forbidden,
  not_found: FAILURE_TEXT.not_found,
  unavailable: 'Chưa tải được bản nháp hoặc tài khoản hãng. Kiểm tra kết nối rồi thử lại.',
};
