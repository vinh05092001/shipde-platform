import { LABEL, type FieldName } from '../shipment-drafts/draft-form';
import type { UpdateCommand, UpdateFailure } from './update-api';

/**
 * D15: failures whose answer to a FIRST send proves nothing was recorded under its key: the API
 * checks the body, shipment status, open update, version, requote confirmation, account and
 * capability before it claims the update, and a reused key with another body names another
 * command. Every other answer, and every answer to a resend, keeps the key frozen.
 */
const NOTHING_RECORDED = new Set<UpdateFailure>([
  'rejected',
  'account_not_usable',
  'stale',
  'requote',
  'not_updatable',
  'past_pickup',
  'in_progress',
  'key_conflict',
  'unsupported',
  'carrier_unavailable',
]);

/** `failure` is null for a recorded command; `resent` for a frozen key sent again. */
export function keepsUpdateKey(failure: UpdateFailure | null, resent: boolean): boolean {
  return failure === null || resent || !NOTHING_RECORDED.has(failure);
}

/** A settled command ends its key: the next change is a new command (D15). */
export const isSettled = (command: UpdateCommand) =>
  command.status === 'UPDATED' || command.status === 'UPDATE_FAILED';

export const fieldList = (fields: readonly string[]) =>
  fields.map((f) => (LABEL[f as FieldName] ?? f).toLowerCase()).join(', ');

const FAILURE_TEXT: Record<NonNullable<UpdateCommand['failure_code']>, string> = {
  CARRIER_REJECTED: 'Hãng vận chuyển từ chối thay đổi này.',
  CARRIER_AUTH_REQUIRED: 'Tài khoản hãng cần được xác thực lại.',
  CARRIER_UNSUPPORTED: 'Hãng chưa hỗ trợ sửa vận đơn cho tài khoản này.',
  CARRIER_UNAVAILABLE: 'Hãng tạm thời không phục vụ.',
  UPDATE_NOT_APPLIED: 'Đối soát cho thấy hãng vẫn giữ giá trị cũ, nên thay đổi chưa được áp dụng.',
};

const vnd = (n: number) => `${n.toLocaleString('vi-VN')} ₫`;

/** What a recorded command says, from its status, codes and numbers only (D16). */
export function commandText(c: UpdateCommand): string {
  if (c.status === 'UPDATED') {
    const head = `Đã cập nhật vận đơn (phiên bản ${c.new_version}).`;
    if (c.requote_status === 'REQUOTED' && c.fee_vnd !== null)
      return `${head} Phí mới hãng tính lại: ${vnd(c.fee_vnd)}.`;
    if (c.requote_status === 'REQUOTE_REQUIRED')
      return `${head} Hãng chưa trả phí mới: phí cũ không còn đúng, cần báo giá lại.`;
    return head;
  }
  if (c.status === 'UPDATE_FAILED')
    return `Sửa vận đơn thất bại. ${c.failure_code ? FAILURE_TEXT[c.failure_code] : ''} Vận đơn giữ nguyên phiên bản ${c.base_version}.`;
  if (c.next_action === 'WAIT_FOR_RESULT')
    return 'Yêu cầu sửa vận đơn đang được xử lý. Chưa có kết quả từ hãng.';
  if (c.next_action === 'MANUAL_RECONCILIATION')
    return 'Chưa rõ hãng đã áp dụng thay đổi hay chưa và hệ thống không tự đối soát được. Hãy đối chiếu trực tiếp với hãng; không gửi thay đổi khác cho đến khi có kết quả.';
  return 'Chưa rõ hãng đã áp dụng thay đổi hay chưa. Hệ thống đang tự đối soát với hãng; không gửi lại thay đổi khác, chỉ kiểm tra lại đúng yêu cầu đã gửi.';
}

/** What a failed request says; `kept` when the key stays frozen (the update may be recorded). */
export function updateFailureText(
  kind: UpdateFailure,
  kept: boolean,
  currentVersion: number | null,
  fields: readonly string[]
): string {
  const text: Record<UpdateFailure, string> = {
    unauthenticated: 'Phiên đăng nhập đã hết hạn.',
    forbidden: 'Bạn không có quyền sửa vận đơn này (403).',
    not_found: 'Không tìm thấy vận đơn này trong phạm vi của bạn.',
    rejected: 'Thông tin sửa vận đơn chưa hợp lệ.',
    account_not_usable:
      'Tài khoản hãng của vận đơn này không dùng được để sửa (chưa hoạt động, chưa được cấp quyền hoặc thuộc kho khác).',
    stale: `Vận đơn đã có phiên bản mới hơn${currentVersion ? ` (phiên bản ${currentVersion})` : ''}; giá trị trên form đã được tải lại, kiểm tra rồi gửi lại.`,
    requote: `Thay đổi ${fieldList(fields)} làm thay đổi phí vận chuyển. Xác nhận báo giá lại rồi gửi lại; chưa có gì được gửi đi.`,
    not_updatable: 'Trạng thái vận đơn không cho phép sửa. Tải lại trang để xem trạng thái mới.',
    past_pickup:
      'Hàng đã được lấy hoặc đang vận chuyển nên không sửa được trên hệ thống nữa. Liên hệ hãng vận chuyển để thay đổi.',
    in_progress:
      'Vận đơn đang có một yêu cầu sửa khác chưa có kết quả. Chờ hệ thống đối soát xong rồi tải lại trang.',
    key_conflict: 'Yêu cầu bị từ chối vì trùng khóa.',
    unsupported: 'Hãng chưa hỗ trợ sửa vận đơn cho tài khoản này. Chưa có gì được gửi đi.',
    carrier_unavailable: 'Hãng tạm thời không phục vụ. Chưa có gì được gửi đi; thử lại sau.',
    unknown: 'Không nhận được kết quả rõ ràng.',
  };
  return kept
    ? `${text[kind]} Chưa rõ thay đổi đã được ghi nhận hay chưa; chỉ kiểm tra lại đúng yêu cầu đã gửi.`
    : text[kind];
}
