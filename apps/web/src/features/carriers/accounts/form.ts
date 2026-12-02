/** FEAT-CAR-02 Slice B: pure form rules for the GHN OBSERVE connect form (A1 contract). */

export type Environment = 'sandbox' | 'production';

export interface ConnectDraft {
  alias: string;
  environment: Environment | '';
  external_account_ref: string;
  token: string;
}

export const EMPTY_DRAFT: ConnectDraft = {
  alias: '',
  environment: '',
  external_account_ref: '',
  token: '',
};

/** Field names as the API reports them, mapped to the form control that owns each one. */
export const FIELD_OF: Record<string, keyof ConnectDraft> = {
  alias: 'alias',
  environment: 'environment',
  external_account_ref: 'external_account_ref',
  'credential.token': 'token',
};

export type FieldErrors = Partial<Record<keyof ConnectDraft, string>>;

const MESSAGES: Record<keyof ConnectDraft, string> = {
  alias: 'Nhập tên gợi nhớ (tối đa 128 ký tự, không chứa ký tự điều khiển).',
  environment: 'Chọn môi trường Thử nghiệm hoặc Thật.',
  external_account_ref: 'Nhập mã cửa hàng GHN (Shop ID) chỉ gồm chữ số.',
  token: 'Nhập API token GHN.',
};

export function fieldMessage(field: keyof ConnectDraft) {
  return MESSAGES[field];
}

/** Mirrors the server rules so obvious mistakes never leave the browser. */
export function validateDraft(draft: ConnectDraft): FieldErrors {
  const errors: FieldErrors = {};
  const alias = draft.alias.trim();
  if (!alias || [...alias].length > 128 || /\p{Cc}/u.test(alias)) errors.alias = MESSAGES.alias;
  if (draft.environment !== 'sandbox' && draft.environment !== 'production')
    errors.environment = MESSAGES.environment;
  if (!/^[1-9][0-9]{0,31}$/.test(draft.external_account_ref.trim()))
    errors.external_account_ref = MESSAGES.external_account_ref;
  if (!draft.token.trim() || draft.token.length > 4096) errors.token = MESSAGES.token;
  return errors;
}

/** D4: Slice B connects at whole-shop scope only; the shop comes from the signed-in session. */
export function connectBody(draft: ConnectDraft, shopId: string) {
  return {
    carrier_code: 'GHN',
    permission_profile: 'OBSERVE',
    alias: draft.alias.trim(),
    environment: draft.environment,
    external_account_ref: draft.external_account_ref.trim(),
    scope: { shop_id: shopId, warehouse_id: null },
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
  sandbox: 'Thử nghiệm (sandbox)',
  production: 'Thật (production)',
};

export const STATUS_LABEL: Record<string, string> = {
  DRAFT: 'Nháp',
  TESTING: 'Đang chờ kiểm tra kết nối',
  ACTIVE: 'Đang hoạt động',
  INVALID: 'Kiểm tra thất bại',
};

export function statusLabel(status: string) {
  return Object.hasOwn(STATUS_LABEL, status) ? STATUS_LABEL[status] : 'Không xác định';
}
