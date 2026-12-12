import type { ShipmentDraft } from '../shipment-drafts/draft-api';
import type { CreateCommand, CreateFailure, FrozenCommand } from './create-api';

/**
 * D17: failures whose answer to a FIRST send proves nothing was recorded under its key: the API
 * validates the body, version, existing command and account before it claims the draft, and a 422
 * is refused before any state change (D6). Every other answer, and every answer to a resend of the
 * frozen key, keeps the key, so the only next request is that same key and body.
 */
const NOTHING_RECORDED = new Set(
  'rejected account_not_usable stale exists quote_expired key_conflict unsupported address_recipient address_pickup carrier_unavailable'.split(
    ' '
  )
);

/** `failure` is null when the answer was a recorded command; `resent` for a frozen key sent again. */
export function keepsKey(failure: CreateFailure | null, resent: boolean): boolean {
  return failure === null || resent || !NOTHING_RECORDED.has(failure);
}

/**
 * What the create section offers (D18):
 * - `send`: the draft is DRAFT and this tab holds no command for it; the only state with a button
 *   that makes a new key.
 * - `created` / `failed`: a recorded settled command.
 * - `check`: this tab holds the key and the outcome is unknown, running or unanswered; the only
 *   action resends that key and body, so the API reconciles before any retry.
 * - `manual`: only a person can settle it; the Slice C settle form (D19), never a create.
 * - `blocked`: the draft was sent from another tab or by another user and is still running or
 *   unknown; no key here, so only a reload, never a create.
 * - `none`: nothing to offer (settled or discarded drafts this tab did not send).
 */
export type Panel = 'send' | 'created' | 'failed' | 'check' | 'manual' | 'blocked' | 'none';

export function panelOf(
  status: ShipmentDraft['status'],
  command: CreateCommand | null,
  frozen: FrozenCommand | null
): Panel {
  if (command) {
    if (command.next_action === null) return 'created';
    if (command.next_action === 'CREATE_NEW_DRAFT') return 'failed';
    return command.next_action === 'MANUAL_RECONCILIATION' ? 'manual' : 'check';
  }
  if (frozen) return 'check';
  if (status === 'DRAFT') return 'send';
  return status === 'CREATING' || status === 'CREATE_OUTCOME_UNKNOWN' ? 'blocked' : 'none';
}

/**
 * D17: a tab reopened while it holds a sent command asks once with that key and body, but only for
 * a draft that is no longer DRAFT (the command was claimed); on a DRAFT the resend waits for a press.
 */
export function resumesOnOpen(
  status: ShipmentDraft['status'],
  command: CreateCommand | null,
  frozen: FrozenCommand | null
): boolean {
  return frozen !== null && command === null && status !== 'DRAFT';
}

/** Failure codes in words; the code itself is never shown as server text. */
export const FAILURE_TEXT: Record<NonNullable<CreateCommand['failure_code']>, string> = {
  CARRIER_REJECTED: 'Hãng vận chuyển từ chối đơn này.',
  CARRIER_AUTH_REQUIRED: 'Tài khoản hãng cần được xác thực lại.',
  CARRIER_UNSUPPORTED: 'Hãng chưa hỗ trợ tạo vận đơn cho tài khoản này.',
  CARRIER_UNAVAILABLE: 'Hãng tạm thời không phục vụ.',
  CONFIRMED_NOT_CREATED: 'Đã xác nhận hãng không tạo vận đơn.',
  QUOTE_ROUTE_UNSUPPORTED:
    'Không thể tạo vận đơn đúng tuyến đã báo giá. Hãy kiểm tra địa chỉ lấy và giao hàng. Chưa gửi yêu cầu tạo vận đơn.',
  QUOTE_EXPIRED: 'Báo giá đã hết hạn. Chưa gửi yêu cầu tạo vận đơn. Hãy xác nhận báo giá mới.',
};

/** What a failed request says; `kept` when the key stays frozen (the outcome may be recorded). */
export function failureText(kind: CreateFailure, kept: boolean, currentVersion: number | null) {
  const text: Record<CreateFailure, string> = {
    unauthenticated: 'Phiên đăng nhập đã hết hạn.',
    forbidden: 'Bạn không có quyền tạo vận đơn cho bản nháp này (403).',
    not_found: 'Không tìm thấy bản nháp này trong phạm vi của bạn.',
    rejected: 'Yêu cầu tạo vận đơn chưa hợp lệ.',
    account_not_usable:
      'Tài khoản hãng này không dùng được để tạo vận đơn (chưa hoạt động, chưa được cấp quyền hoặc thuộc kho khác).',
    stale: `Bản nháp đã có phiên bản mới hơn${currentVersion ? ` (phiên bản ${currentVersion})` : ''}; kiểm tra lại trước khi gửi.`,
    exists: 'Bản nháp này đã được gửi tạo vận đơn từ nơi khác.',
    quote_expired: 'Báo giá đã hết hạn hoặc bản nháp đã đổi. Hãy xác nhận báo giá mới.',
    key_conflict: 'Yêu cầu bị từ chối vì trùng khóa.',
    unsupported: 'Hãng chưa hỗ trợ tạo vận đơn cho tài khoản này. Chưa có gì được gửi đi.',
    address_recipient:
      'Địa chỉ người nhận chưa được xác nhận theo danh mục hành chính. Mở đơn gốc, bấm "Kiểm tra địa chỉ" rồi gửi lại. Chưa có gì được gửi đi.',
    address_pickup:
      'Địa chỉ kho lấy hàng chưa được xác nhận theo danh mục hành chính. Kiểm tra lại địa chỉ kho rồi gửi lại. Chưa có gì được gửi đi.',
    carrier_unavailable: 'Hãng tạm thời không phục vụ. Chưa có gì được gửi đi; thử lại sau.',
    unknown: 'Không nhận được kết quả rõ ràng.',
  };
  return kept
    ? `${text[kind]} Chưa rõ vận đơn đã được tạo hay chưa; chỉ kiểm tra lại đúng yêu cầu đã gửi.`
    : text[kind];
}
