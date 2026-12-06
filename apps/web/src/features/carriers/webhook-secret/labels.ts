import { formatDateTime } from '@/features/shipment-drafts/date-time';
import {
  MAX_OVERLAP_SECONDS,
  UUID,
  type CarrierWebhookSecret,
  type WebhookSecretFailure,
  type WebhookSecretOperation,
} from './api';

/** Matches A2b BLOCKED_STATUSES: revoked and unconnected draft accounts never expose or rotate secrets. */
export const BLOCKED_WEBHOOK_SECRET_STATUSES: readonly string[] = ['REVOKED', 'DRAFT'];

export interface WebhookSecretAccount {
  id: string;
  carrier_code?: unknown;
  alias?: unknown;
  status?: unknown;
  scope?: { shop_id?: unknown } | null;
}

export const MASKED_SECRET_PLACEHOLDER = '••••••••••••••••••••••••••••••••';

export interface OverlapPreset {
  seconds: number;
  label: string;
}

export const OVERLAP_PRESETS: readonly OverlapPreset[] = [
  { seconds: 0, label: '0 giây (ngắt ngay)' },
  { seconds: 900, label: '15 phút' },
  { seconds: 3600, label: '1 giờ' },
  { seconds: 86400, label: '24 giờ' },
];

export function canManageWebhookSecret(
  account: WebhookSecretAccount,
  shopId: string | null
): boolean {
  if (!UUID.test(account.id)) return false;
  if (typeof account.status !== 'string' || !account.status.trim()) return false;
  if (BLOCKED_WEBHOOK_SECRET_STATUSES.includes(account.status.toUpperCase())) return false;
  const accountShop = account.scope?.shop_id;
  return Boolean(
    shopId &&
      UUID.test(shopId) &&
      typeof accountShop === 'string' &&
      accountShop.toLowerCase() === shopId.toLowerCase()
  );
}

export function blockedAccountReason(status: unknown): string {
  const upper = typeof status === 'string' ? status.toUpperCase() : '';
  if (upper === 'REVOKED') {
    return 'Tài khoản đã thu hồi nên không thể xem hoặc xoay bí mật webhook.';
  }
  if (upper === 'DRAFT') {
    return 'Tài khoản chưa hoàn tất kết nối nên chưa có bí mật webhook khả dụng.';
  }
  return 'Trạng thái hoặc phạm vi tài khoản hiện không cho phép quản lý bí mật webhook.';
}

export function parseOverlapInput(
  raw: string
): { ok: true; seconds: number } | { ok: false; message: string } {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) {
    return {
      ok: false,
      message: `Nhập số nguyên giây từ 0 đến ${MAX_OVERLAP_SECONDS.toLocaleString('vi-VN')}.`,
    };
  }
  const seconds = Number(trimmed);
  if (!Number.isSafeInteger(seconds) || seconds < 0 || seconds > MAX_OVERLAP_SECONDS) {
    return {
      ok: false,
      message: `Thời gian chuyển tiếp phải nằm trong khoảng 0 đến ${MAX_OVERLAP_SECONDS.toLocaleString('vi-VN')} giây (tối đa 24 giờ).`,
    };
  }
  return { ok: true, seconds };
}

export function formatOverlapDuration(seconds: number): string {
  if (seconds === 0) return '0 giây (ngắt hiệu lực khóa cũ ngay lập tức)';
  const formatted = seconds.toLocaleString('vi-VN');
  if (seconds % 3600 === 0) return `${formatted} giây (${seconds / 3600} giờ)`;
  if (seconds % 60 === 0) return `${formatted} giây (${seconds / 60} phút)`;
  return `${formatted} giây`;
}

export function formatOverlapSummary(secret: CarrierWebhookSecret): string {
  if (secret.previous_key_version !== null && secret.previous_expires_at !== null) {
    const until = formatDateTime(secret.previous_expires_at) ?? secret.previous_expires_at;
    return `Khóa cũ v${secret.previous_key_version} vẫn được chấp nhận đến ${until}.`;
  }
  return secret.rotated_at
    ? 'Không còn khóa cũ trong thời gian chuyển tiếp (chỉ chấp nhận khóa hiện tại).'
    : 'Chưa từng xoay khóa; chưa có khóa cũ đang chuyển tiếp.';
}

export function formatRotatedAt(rotatedAt: string | null): string {
  if (!rotatedAt) return 'Chưa từng xoay';
  return formatDateTime(rotatedAt) ?? rotatedAt;
}

export const MAYBE_ROTATED =
  'Chưa rõ lần xoay trước đã được lưu hay chưa. Đóng hộp thoại, xác minh lại quyền truy cập rồi mở lại để kiểm tra phiên bản khóa hiện tại.';

export function failureText(
  operation: WebhookSecretOperation,
  kind: WebhookSecretFailure,
  afterUnknown: boolean
): string {
  const isRotate = operation === 'rotate';
  const base: Record<WebhookSecretFailure, string> = {
    expired: 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại trước khi thực hiện tiếp.',
    forbidden:
      'Chỉ chủ cửa hàng (vai trò hệ thống OWNER) có quyền kết nối hãng mới được xem hoặc xoay bí mật webhook. Chưa có thay đổi nào.',
    fresh_mfa:
      'Thao tác này yêu cầu phiên đăng nhập đã xác thực hai yếu tố (MFA) gần đây. Hãy đăng nhập lại với mã xác thực hai yếu tố rồi mở lại tài khoản này.',
    invalid: isRotate
      ? 'Thông số thời gian chuyển tiếp không hợp lệ nên bí mật chưa được xoay. Kiểm tra lại số giây từ 0 đến 86.400.'
      : 'Yêu cầu xem bí mật webhook không hợp lệ. Tải lại danh sách tài khoản rồi thử lại.',
    not_found:
      'Không tìm thấy tài khoản hãng này trong phạm vi cửa hàng của bạn. Danh sách tài khoản đã được tải lại.',
    state_conflict: isRotate
      ? 'Trạng thái tài khoản hoặc phiên bản khóa đã thay đổi nên yêu cầu xoay bị từ chối. Danh sách tài khoản đã được tải lại; hãy xem bí mật hiện tại để kiểm tra phiên bản mới nhất.'
      : 'Trạng thái hiện tại của tài khoản không cho phép xem bí mật webhook. Danh sách tài khoản đã được tải lại.',
    key_conflict:
      'Mã yêu cầu xoay trước đó gắn với nội dung hoặc tài khoản khác. Chọn lại thời gian chuyển tiếp và xác nhận yêu cầu mới.',
    unknown: isRotate
      ? 'Chưa xác nhận được kết quả xoay bí mật từ máy chủ. Bấm "Gửi lại yêu cầu xoay" sẽ gửi lại đúng tài khoản, thời gian chuyển tiếp và mã yêu cầu ban đầu để tránh xoay hai lần.'
      : 'Chưa nhận được phản hồi hợp lệ khi lấy bí mật webhook. Không có thay đổi nào; hãy thử lại.',
  };
  if (isRotate && afterUnknown && kind !== 'unknown') {
    return kind === 'fresh_mfa' || kind === 'expired'
      ? `${base[kind]} ${MAYBE_ROTATED}`
      : MAYBE_ROTATED;
  }
  return base[kind];
}
