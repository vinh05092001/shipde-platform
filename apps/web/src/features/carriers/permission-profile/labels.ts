import type { Profile, ProfileFailure, ProfileOutcome } from './api';

export const PROFILE_LABEL: Record<Profile, string> = {
  OBSERVE: 'Chỉ theo dõi',
  ACTION: 'Thao tác',
};

/** D-B2: a commit, an ambiguous answer or a vanished account re-reads the list before more edits. */
export function refetches(outcome: ProfileOutcome) {
  return (
    outcome.kind === 'saved' || outcome.failure === 'unknown' || outcome.failure === 'not_found'
  );
}

/** D-B4: these keep the control locked; only a new sign-in or the owner can change them. */
export function locks(outcome: ProfileOutcome | null) {
  return (
    outcome?.kind === 'failure' &&
    (outcome.failure === 'forbidden' ||
      outcome.failure === 'expired' ||
      outcome.failure === 'mfa_required')
  );
}

export const FAILURE_TEXT: Record<ProfileFailure, string> = {
  invalid: 'Yêu cầu đổi quyền không hợp lệ nên chưa được lưu. Hãy thử lại.',
  expired: 'Phiên đăng nhập đã hết hạn. Quyền chưa được đổi; vui lòng đăng nhập lại.',
  forbidden:
    'Bạn không có quyền đổi quyền thao tác của tài khoản hãng. Quyền chưa được đổi; liên hệ chủ cửa hàng.',
  mfa_required:
    'Cần xác thực lại hai yếu tố trước khi đổi quyền. Quyền chưa được đổi; hãy đăng nhập lại rồi thử lại.',
  not_found: 'Không tìm thấy tài khoản này trong phạm vi của bạn. Quyền chưa được đổi.',
  unknown: 'Chưa xác nhận được kết quả đổi quyền. Yêu cầu có thể đã được lưu.',
};

/** The line after the outcome: what the list re-read showed, or that it could not be read. */
export function listLine(outcome: ProfileOutcome, fresh: boolean) {
  if (!fresh)
    return 'Chưa tải lại được danh sách nên chưa biết quyền đang lưu. Bấm "Tải lại" trước khi đổi tiếp.';
  if (!refetches(outcome)) return null;
  return 'Danh sách đã được tải lại; quyền hiển thị là quyền đang lưu.';
}

/** D-B3: verification stays separate from the shop's permission choice. */
export function verificationNote(profile: Profile, status: string) {
  if (profile === 'OBSERVE')
    return 'Chỉ theo dõi: ShipDe không gửi lệnh tạo, cập nhật hay huỷ vận đơn qua tài khoản này.';
  if (status !== 'ACTIVE')
    return 'Đã cho phép thao tác nhưng kết nối chưa được xác minh: lệnh gửi hãng vẫn bị chặn cho đến khi kiểm tra kết nối thành công.';
  return 'Đã cho phép thao tác. Kết nối đã được kiểm tra; mỗi lệnh vẫn cần năng lực được hãng xác minh.';
}
