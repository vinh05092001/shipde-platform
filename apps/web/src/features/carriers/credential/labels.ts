/** FEAT-CAR-05 Slice B: pure labels and eligibility for the SCR-CAR-01 credential column (D15). */

import type { CredentialFailure, CredentialOperation, LifecycleResult } from './api';
import { checkedAtLabel } from '../connection-test/labels';

/** D1: the states the API rotates from; REVOKED, DRAFT and any new state are refused. */
export const ROTATABLE_STATUSES: readonly string[] = [
  'TESTING',
  'ACTIVE',
  'DEGRADED',
  'EXPIRED',
  'INVALID',
];

export interface CredentialAccount {
  id: string;
  carrier_code?: unknown;
  alias?: unknown;
  status?: unknown;
}

const statusOf = (a: CredentialAccount) => (typeof a.status === 'string' ? a.status : '');

/** Rotation stores a GHN token (the only carrier A1 seals) on a connected, unrevoked account. */
export function canRotate(account: CredentialAccount, support = false) {
  return (
    (support || account.carrier_code === 'GHN') && ROTATABLE_STATUSES.includes(statusOf(account))
  );
}

/** D6: revocation applies to every account that still holds a credential. */
export function canRevoke(account: CredentialAccount) {
  return statusOf(account) !== 'REVOKED';
}

const CREDENTIAL_STATE: Record<string, string> = {
  ACTIVE: 'Đang dùng',
  DEGRADED: 'Đang dùng',
  TESTING: 'Token mới, chờ kiểm tra kết nối',
  INVALID: 'Bị hãng từ chối, cần đổi token',
  EXPIRED: 'Đã hết hạn, cần đổi token',
  REVOKED: 'Đã thu hồi, không còn token nào được lưu',
};

/** D15: derive the credential state from the account status. */
export function credentialStateLabel(status: unknown) {
  return typeof status === 'string' && Object.hasOwn(CREDENTIAL_STATE, status)
    ? CREDENTIAL_STATE[status]
    : 'Chưa kết nối xong';
}

export const EXPIRY_NOT_TRACKED = 'Hạn dùng: chưa theo dõi';

export function credentialExpiryLabel(expiresAt: string | null | undefined) {
  const date = checkedAtLabel(expiresAt ?? null);
  return date ? `Hạn dùng: ${date}` : EXPIRY_NOT_TRACKED;
}

export const OPERATION_LABEL: Record<CredentialOperation, string> = {
  rotate: 'Đổi token',
  revoke: 'Thu hồi token',
};

export const FAILURE_TEXT: Record<CredentialFailure, string> = {
  expired: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
  forbidden: 'Chỉ chủ cửa hàng có quyền kết nối hãng mới được đổi hoặc thu hồi token.',
  fresh_mfa:
    'Thao tác này cần xác thực hai yếu tố gần đây. Hãy đăng nhập lại với mã xác thực rồi thực hiện lại.',
  invalid: 'Token mới chưa hợp lệ. Nhập lại token GHN rồi gửi.',
  not_found: 'Không tìm thấy tài khoản này trong cửa hàng. Danh sách đã được tải lại.',
  state_conflict:
    'Trạng thái hiện tại của tài khoản không cho phép thao tác này. Danh sách đã được tải lại.',
  key_conflict: 'Yêu cầu trước đó có nội dung khác. Nhập lại token rồi gửi yêu cầu mới.',
  unknown:
    'Chưa xác nhận được kết quả. Gửi lại sẽ dùng đúng yêu cầu này và không đổi token hai lần.',
};

/** A definite rejection after a lost answer cannot prove the earlier attempt was not saved. */
export const MAYBE_SAVED =
  'Chưa rõ yêu cầu trước đã được lưu hay chưa; hãy xem trạng thái trong danh sách.';

export function resultText(result: LifecycleResult) {
  return result.status === 'REVOKED'
    ? 'Đã thu hồi token. Mọi phiên bản đã lưu bị xoá; tài khoản không dùng được nữa.'
    : `Đã đổi token (phiên bản ${result.credential_version}). Tài khoản chờ kiểm tra kết nối trước khi dùng lại.`;
}
