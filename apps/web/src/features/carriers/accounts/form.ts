/** FEAT-CAR-02: pure form rules for connecting a carrier account. */

import type { CarrierAccountSummary, Failure, Result } from './api';

export type Environment = 'sandbox' | 'production';
export type ConnectCarrier = 'GHN' | 'GHTK';

export interface ConnectDraft {
  carrier_code: ConnectCarrier;
  alias: string;
  environment: Environment;
  permission_profile: CarrierAccountSummary['permission_profile'];
  external_account_ref: string;
  token: string;
  warehouse_id?: string;
}

export const EMPTY_DRAFT: ConnectDraft = {
  carrier_code: 'GHN',
  alias: '',
  environment: 'production',
  permission_profile: 'OBSERVE',
  external_account_ref: '',
  token: '',
};

/** Field names as the API reports them, mapped to the form control that owns each one. */
type ConnectField = Exclude<keyof ConnectDraft, 'carrier_code'>;

export const FIELD_OF: Record<string, ConnectField> = {
  alias: 'alias',
  environment: 'environment',
  permission_profile: 'permission_profile',
  external_account_ref: 'external_account_ref',
  'credential.token': 'token',
  'scope.warehouse_id': 'warehouse_id',
};

export type FieldErrors = Partial<Record<keyof ConnectDraft, string>>;

const MESSAGES: Record<ConnectField, string> = {
  alias: 'Nhập tên gợi nhớ (tối đa 128 ký tự, không chứa ký tự điều khiển).',
  environment: 'Chọn môi trường thử nghiệm hoặc thực tế.',
  permission_profile: 'Chọn quyền Chỉ theo dõi hoặc Cho phép thao tác.',
  external_account_ref: 'Nhập mã cửa hàng GHN chỉ gồm chữ số.',
  token: 'Nhập API token của hãng.',
  warehouse_id: 'Chọn kho hợp lệ hoặc kết nối cho toàn cửa hàng.',
};

export function fieldMessage(field: ConnectField) {
  return MESSAGES[field];
}

/** Mirrors the server rules so obvious mistakes never leave the browser. */
export function validateDraft(draft: ConnectDraft): FieldErrors {
  const errors: FieldErrors = {};
  const alias = draft.alias.trim().normalize('NFC');
  if (!alias || [...alias].length > 128 || /\p{Cc}/u.test(alias)) errors.alias = MESSAGES.alias;
  if (draft.environment !== 'sandbox' && draft.environment !== 'production')
    errors.environment = MESSAGES.environment;
  if (draft.carrier_code === 'GHN' && !/^[1-9][0-9]{0,31}$/.test(draft.external_account_ref.trim()))
    errors.external_account_ref = MESSAGES.external_account_ref;
  if (!draft.token.trim() || [...draft.token].length > 4096) errors.token = MESSAGES.token;
  return errors;
}

/** D4: the shop comes from the signed-in session and the caller may choose a warehouse. */
export function connectBody(draft: ConnectDraft, shopId: string) {
  return {
    carrier_code: draft.carrier_code,
    permission_profile: draft.permission_profile,
    alias: draft.alias.trim(),
    environment: draft.environment,
    external_account_ref: draft.carrier_code === 'GHN' ? draft.external_account_ref.trim() : null,
    scope: { shop_id: shopId, warehouse_id: draft.warehouse_id || null },
    credential: { token: draft.token },
  };
}

/** Server field errors keep only the field name; the server never echoes submitted values. */
export function serverFieldErrors(fields: unknown): { fields: FieldErrors; other: boolean } {
  const result: FieldErrors = {};
  let other = false;
  for (const entry of Array.isArray(fields) ? fields : []) {
    const name = entry && typeof entry === 'object' ? (entry as { field?: unknown }).field : null;
    const key = typeof name === 'string' && Object.hasOwn(FIELD_OF, name) ? FIELD_OF[name] : null;
    if (key) result[key] = MESSAGES[key];
    else other = true;
  }
  return { fields: result, other };
}

export const ENVIRONMENT_LABEL: Record<string, string> = {
  sandbox: 'Thử nghiệm',
  production: 'Thực tế',
};

export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Nháp',
  TESTING: 'Đang chờ kiểm tra kết nối',
  ACTIVE: 'Đang hoạt động',
  INVALID: 'Kiểm tra thất bại',
  DEGRADED: 'Hoạt động không ổn định',
  EXPIRED: 'Hết hạn',
  REVOKED: 'Đã thu hồi',
};

export function statusLabel(status: string) {
  return Object.hasOwn(STATUS_LABEL, status) ? STATUS_LABEL[status] : 'Không xác định';
}

export const FAILURE_TEXT: Record<Failure['kind'], string> = {
  invalid: 'Một số trường chưa hợp lệ. Sửa các trường được đánh dấu rồi gửi lại.',
  alias_conflict: 'Tên gợi nhớ đã được dùng cho tài khoản khác của cửa hàng. Chưa có gì được lưu.',
  key_conflict: 'Yêu cầu trước đó có nội dung khác. Chưa có gì được lưu; hãy gửi lại.',
  limit_reached:
    'Cửa hàng đã đạt hạn mức tài khoản hãng. Chưa có gì được lưu; liên hệ quản trị nền tảng để nâng hạn mức.',
  forbidden: 'Bạn không có quyền kết nối tài khoản hãng trong phạm vi này. Chưa có gì được lưu.',
  expired: 'Phiên đăng nhập đã hết hạn. Chưa có gì được lưu; vui lòng đăng nhập lại.',
  mfa_required:
    'Cần xác thực lại hai yếu tố trước khi cấp quyền thao tác. Chưa có gì được lưu; hãy đăng nhập lại rồi thử lại.',
  rejected: 'Máy chủ từ chối yêu cầu. Chưa có gì được lưu; thử lại sau.',
  unavailable:
    'Dịch vụ kiểm tra kết nối chưa hoạt động cho môi trường này. Chưa có gì được lưu; thử lại sau.',
  unknown:
    'Chưa xác nhận được kết quả. Gửi lại sẽ dùng đúng yêu cầu này và không tạo thêm tài khoản.',
};

/** B4: once an outcome was unknown, a later rejection cannot prove nothing was saved. */
const MAYBE_SAVED = 'Chưa rõ yêu cầu trước đã được lưu hay chưa';
const CHECK_LIST = 'kiểm tra danh sách tài khoản trước khi kết nối lại.';

export function failureText(kind: Failure['kind'], afterUnknown: boolean) {
  if (!afterUnknown || kind === 'unknown') return FAILURE_TEXT[kind];
  if (kind === 'expired')
    return `Phiên đăng nhập đã hết hạn. ${MAYBE_SAVED}; hãy đăng nhập lại rồi ${CHECK_LIST}`;
  if (kind === 'mfa_required')
    return `Cần xác thực lại hai yếu tố. ${MAYBE_SAVED}; hãy đăng nhập lại rồi ${CHECK_LIST}`;
  if (kind === 'forbidden')
    return `Bạn không còn quyền kết nối tài khoản hãng. ${MAYBE_SAVED}; hãy ${CHECK_LIST}`;
  return `Yêu cầu không được chấp nhận. ${MAYBE_SAVED}; hãy ${CHECK_LIST}`;
}

export type ListState =
  | { phase: 'loading' }
  | { phase: 'ready'; accounts: CarrierAccountSummary[] }
  | { phase: 'failed'; failure: Failure };

/**
 * Next list state after GET /carrier-accounts answers. A silent refresh (after a connection
 * test, FEAT-CAR-04 B decision 8) keeps the current rows and their test cooldown on transient
 * failure. An expired session or denied permission clears the rows even during a silent read.
 */
export function settleList(
  prev: ListState,
  result: Result<CarrierAccountSummary[]>,
  opts: { silent: boolean }
): ListState {
  if (result.ok) return { phase: 'ready', accounts: result.data };
  if (
    opts.silent &&
    prev.phase === 'ready' &&
    result.kind !== 'expired' &&
    result.kind !== 'forbidden'
  )
    return prev;
  return { phase: 'failed', failure: result };
}

/** One submitted command: the key, the body sent and the draft it was built from, all frozen. */
export interface ConnectCommand {
  key: string;
  draft: ConnectDraft;
  body: object;
}
