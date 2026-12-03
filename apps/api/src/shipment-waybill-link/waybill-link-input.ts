import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

/** Where the waybill was made: the carrier's own portal, or by hand (phone, counter, paper) (D3). */
export const LINK_SOURCES = ['CARRIER_PORTAL', 'MANUAL'] as const;
export type LinkSource = (typeof LINK_SOURCES)[number];

export type WaybillLinkInput = {
  version: number;
  carrier_account_id: string;
  waybill_code: string;
  source: LinkSource;
};

const KEYS = new Set(['version', 'carrier_account_id', 'waybill_code', 'source']);
/** Carrier waybill codes are letters, digits and `.`, `_`, `-`; no spaces, at most 64 (D4). */
const WAYBILL = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** An unknown key is named only when it looks like a field name; any other text stays unechoed. */
const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

function invalid(fields: CanonicalFieldError[]) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Thông tin liên kết vận đơn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

/**
 * Parses POST /shipment-drafts/{id}/waybill-link. Types are checked before any pattern, the waybill
 * is never trimmed and is stored upper-case (the `shipments.tracking_code` form), the account id is
 * lower-cased. Every invalid field is reported at once.
 */
export function waybillLinkInput(raw: unknown): WaybillLinkInput {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('body', 'Phải là một đối tượng JSON');
    throw invalid(errors);
  }
  const body = raw as Record<string, unknown>;
  for (const key of Object.keys(body).filter((k) => !KEYS.has(k)))
    fail(FIELD_NAME.test(key) ? key : 'body', 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const { version, carrier_account_id, waybill_code, source } = body;
  const versionOk =
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    version <= 2_147_483_647;
  if (!versionOk) fail('version', 'Phải là số nguyên từ 1 đến 2147483647');
  if (!isUuid(carrier_account_id)) fail('carrier_account_id', 'Phải là UUID');
  const waybillOk = typeof waybill_code === 'string' && WAYBILL.test(waybill_code);
  if (!waybillOk)
    fail(
      'waybill_code',
      'Mã vận đơn gồm chữ, số, dấu chấm, gạch dưới, gạch ngang; tối đa 64 ký tự'
    );
  const linkSource = LINK_SOURCES.find((s) => s === source);
  if (!linkSource) fail('source', 'Chọn CARRIER_PORTAL hoặc MANUAL');
  if (errors.length) throw invalid(errors);
  return {
    version: version as number,
    carrier_account_id: (carrier_account_id as string).toLowerCase(),
    waybill_code: (waybill_code as string).toUpperCase(),
    source: linkSource as LinkSource,
  };
}

/** The chosen account is missing, foreign, outside the user's grants or bound to another warehouse. */
export function accountNotUsable(): never {
  throw invalid([
    {
      field: 'carrier_account_id',
      code: 'ACCOUNT_NOT_USABLE',
      message: 'Chọn tài khoản hãng bạn được dùng, thuộc kho gửi của đơn',
    },
  ]);
}
