import { ACTION_LABELS as branchActions } from '@/features/branch-activity/format';

const actionLabels = new Map<string, string>([
  ...Object.entries(branchActions),
  ['BRANCH_DELETED', 'Xóa chi nhánh'],
  ['support_access.request', 'Truy cập cửa hàng qua quyền hỗ trợ'],
  ['support_access.audit_log_read', 'Đọc nhật ký cửa hàng qua quyền hỗ trợ'],
  ['support_access.granted', 'Cấp quyền truy cập hỗ trợ'],
  ['support_access.revoked', 'Thu hồi quyền truy cập hỗ trợ'],
  ['LOGIN', 'Đăng nhập'],
  ['AUTH_LOGIN_FAILED', 'Đăng nhập thất bại'],
  ['AUTH_PASSWORD_CHANGED', 'Đổi mật khẩu'],
  ['SESSION_REVOKED', 'Thu hồi phiên đăng nhập'],
  ['SESSIONS_REVOKED_ALL', 'Thu hồi tất cả phiên đăng nhập'],
  ['ROLE_CREATED', 'Tạo vai trò'],
  ['ROLE_UPDATED', 'Cập nhật vai trò'],
  ['ROLE_DELETED', 'Xóa vai trò'],
  ['USER_UPDATED', 'Cập nhật người dùng'],
  ['USER_ACTIVATED', 'Kích hoạt người dùng'],
  ['USER_DEACTIVATED', 'Vô hiệu hóa người dùng'],
  ['USER_SUSPENDED', 'Tạm ngưng người dùng'],
  ['USER_SCOPE_UPDATED', 'Cập nhật phạm vi truy cập của người dùng'],
  ['SHOP_PROFILE_UPDATED', 'Cập nhật thông tin cửa hàng'],
  ['ORDER_CREATE', 'Tạo đơn hàng'],
  ['ORDER_UPDATE', 'Cập nhật đơn hàng'],
  ['carrier.connect.accepted', 'Chấp nhận kết nối hãng vận chuyển'],
  ['carrier.connect.denied', 'Từ chối kết nối hãng vận chuyển'],
  ['carrier.permission_profile.changed', 'Thay đổi quyền kết nối hãng vận chuyển'],
  ['claim_policy.draft_created', 'Tạo bản nháp chính sách khiếu nại'],
]);

export const auditActionLabel = (action: string) => actionLabels.get(action);
