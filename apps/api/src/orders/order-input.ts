import { parseCanonicalChoice, type CanonicalChoice } from '../addresses/canonical-address';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';

export const FEE_PAYERS = ['SHOP', 'RECIPIENT', 'OTHER'] as const;
export type FeePayer = (typeof FEE_PAYERS)[number];
type Body = Record<string, unknown>;

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const ORDER_CODE = /^[A-Za-z0-9][A-Za-z0-9._\-/]*$/;
const PHONE = /^(?:\+84|0)\d{9,10}$/;
const TOP = [
  'source_order_code',
  'warehouse_id',
  'branch_id',
  'recipient',
  'address',
  'items',
  'parcels',
  'expected_cod_vnd',
  'fee_payer',
  'note',
];
const PARCEL = ['weight_gram', 'length_cm', 'width_cm', 'height_cm', 'declared_value_vnd'];
const DIMENSIONS = ['length_cm', 'width_cm', 'height_cm'] as const;
/** PostgreSQL text cannot hold NUL, and a lone surrogate has no UTF-8 form: such text is rejected. */
const LONE_SURROGATE = /\p{Cs}/u;

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID.test(value);
}

/**
 * FEAT-SRC-03 D3: a value is `REQUIRED` when absent, null or blank text (trimmed here only to
 * classify), and `INVALID` when something non-blank was submitted. Classify the value as submitted,
 * before any normalization.
 */
export function missing(value: unknown): 'INVALID' | 'REQUIRED' {
  return value === undefined || value === null || (typeof value === 'string' && !value.trim())
    ? 'REQUIRED'
    : 'INVALID';
}

/**
 * Collects every field error so the form can mark them all at once. A failed read returns a
 * placeholder that is never persisted, because any recorded error rejects the whole request.
 */
class Reader {
  readonly errors: CanonicalFieldError[] = [];

  /** `REQUIRED` marks an absent value, `INVALID` one that is present but wrong (FEAT-SRC-03 D3). */
  fail(field: string, message: string, code: 'INVALID' | 'REQUIRED' = 'INVALID') {
    this.errors.push({ field, code, message });
  }

  object(value: unknown, field: string, keys: string[]): Body {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      this.fail(field, 'Phải là một đối tượng', missing(value));
      return {};
    }
    // The unknown key is never echoed: a client may have mapped personal data into a property name.
    if (Object.keys(value).some((key) => !keys.includes(key)))
      this.errors.push({ field, code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
    return value as Body;
  }

  /**
   * Blank text is missing. `asTyped` keeps the value exactly as entered instead of trimmed.
   * `submitted` is the value before any normalization; it decides REQUIRED versus INVALID.
   */
  text(
    value: unknown,
    field: string,
    max: number,
    pattern?: RegExp,
    asTyped = false,
    submitted: unknown = value
  ): string {
    const raw = typeof value === 'string' ? value : '';
    const out = asTyped ? raw : raw.trim();
    if (!raw.trim()) this.fail(field, 'Bắt buộc nhập', missing(submitted));
    else if ([...out].length > max) this.fail(field, `Tối đa ${max} ký tự`);
    else if (out.includes('\u0000') || LONE_SURROGATE.test(out))
      this.fail(field, 'Có ký tự không hợp lệ');
    else if (pattern && !pattern.test(out)) this.fail(field, 'Sai định dạng');
    return out;
  }

  optionalText(value: unknown, field: string, max: number): string | null {
    return value === undefined || value === null ? null : this.text(value, field, max);
  }

  int(value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max)
      return value;
    this.fail(field, `Phải là số nguyên từ ${min} đến ${max}`, missing(value));
    return 0;
  }

  uuid(value: unknown, field: string): string {
    if (isUuid(value)) return value.toLowerCase();
    this.fail(field, 'Phải là UUID', missing(value));
    return '';
  }
}

type AddressFields = {
  line1: string;
  province: string;
  district: string;
  ward: string;
  canonical?: CanonicalChoice;
};

function parcelInput(r: Reader, raw: unknown) {
  if (!Array.isArray(raw) || raw.length !== 1)
    r.fail('parcels', 'Cần đúng một kiện hàng', missing(raw));
  const p = r.object(Array.isArray(raw) ? raw[0] : undefined, 'parcels[0]', PARCEL);
  const [length_cm, width_cm, height_cm] = DIMENSIONS.map((key) =>
    p[key] === undefined || p[key] === null ? null : r.int(p[key], `parcels[0].${key}`, 1, 1000)
  );
  const given = [length_cm, width_cm, height_cm].filter((d) => d !== null).length;
  if (given !== 0 && given !== 3)
    r.fail('parcels[0]', 'Nhập đủ dài, rộng, cao hoặc bỏ trống cả ba');
  return {
    weight_gram: r.int(p.weight_gram, 'parcels[0].weight_gram', 1, 1_000_000),
    length_cm,
    width_cm,
    height_cm,
    declared_value_vnd: r.int(p.declared_value_vnd, 'parcels[0].declared_value_vnd', 0),
  };
}

function itemsInput(r: Reader, raw: unknown) {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length < 1 || list.length > 50)
    r.fail('items', 'Cần từ 1 đến 50 mặt hàng', missing(raw));
  return list.slice(0, 50).map((value, i) => {
    const item = r.object(value, `items[${i}]`, ['name', 'sku', 'quantity']);
    return {
      line_no: i + 1,
      name: r.text(item.name, `items[${i}].name`, 255),
      sku: r.optionalText(item.sku, `items[${i}].sku`, 64),
      quantity: r.int(item.quantity, `items[${i}].quantity`, 1, 9999),
    };
  });
}

/**
 * Parses an order body and returns every field error instead of throwing, so FEAT-SRC-03 validation
 * can report them as blocking issues. The address text stays as typed; `address.canonical` is the
 * candidate the user confirmed, checked against that text on save (FEAT-ADR-01 D12).
 */
export function parseManualOrder(raw: unknown) {
  const r = new Reader();
  const body = r.object(raw, 'body', TOP);
  const recipient = r.object(body.recipient, 'recipient', ['name', 'phone']);
  const address = r.object(body.address, 'address', [
    'line1',
    'province',
    'district',
    'ward',
    'canonical',
  ]);
  const canonical = parseCanonicalChoice(address.canonical, 'address.canonical');
  r.errors.push(...canonical.errors);
  const phone = typeof recipient.phone === 'string' ? recipient.phone.replace(/[\s.-]/g, '') : '';
  const fee_payer = FEE_PAYERS.find((payer) => payer === body.fee_payer);
  if (!fee_payer) r.fail('fee_payer', 'Chọn SHOP, RECIPIENT hoặc OTHER', missing(body.fee_payer));
  const input = {
    source_order_code: r.text(body.source_order_code, 'source_order_code', 64, ORDER_CODE),
    warehouse_id: r.uuid(body.warehouse_id, 'warehouse_id'),
    branch_id:
      body.branch_id === undefined || body.branch_id === null
        ? null
        : r.uuid(body.branch_id, 'branch_id'),
    recipient: {
      name: r.text(recipient.name, 'recipient.name', 255),
      phone: r.text(phone, 'recipient.phone', 13, PHONE, false, recipient.phone),
    },
    address: {
      line1: r.text(address.line1, 'address.line1', 500, undefined, true),
      province: r.text(address.province, 'address.province', 128, undefined, true),
      district: r.text(address.district, 'address.district', 128, undefined, true),
      ward: r.text(address.ward, 'address.ward', 128, undefined, true),
      // Present only when sent, so request and payload hashes of bodies without it stay unchanged.
      ...(canonical.choice ? { canonical: canonical.choice } : {}),
    } as AddressFields,
    items: itemsInput(r, body.items),
    parcel: parcelInput(r, body.parcels),
    expected_cod_vnd: r.int(body.expected_cod_vnd, 'expected_cod_vnd', 0),
    fee_payer: fee_payer ?? 'SHOP',
    note: r.optionalText(body.note, 'note', 500),
  };
  return { input, errors: r.errors };
}

/** Parses POST /orders; any field error rejects the whole request. */
export function manualOrderInput(raw: unknown) {
  const { input, errors } = parseManualOrder(raw);
  if (errors.length) throw invalid(errors);
  return input;
}

export type ManualOrderInput = ReturnType<typeof manualOrderInput>;

/** FEAT-SRC-03 D2: the prohibited-goods acknowledgement; only the JSON value true satisfies it. */
export const PROHIBITED_GOODS_ACK = 'prohibited_goods_acknowledged';
export const ACK_REQUIRED_MESSAGE = 'Xác nhận hàng gửi không thuộc danh mục hàng cấm';

/** Splits the acknowledgement off an order body; the rest parses as a FEAT-SRC-01 order. */
export function splitAcknowledgement(raw: unknown): { body: unknown; acknowledged: boolean } {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return { body: raw, acknowledged: false };
  const body = new Map(Object.entries(raw));
  const acknowledged = body.get(PROHIBITED_GOODS_ACK) === true;
  body.delete(PROHIBITED_GOODS_ACK);
  return { body: Object.fromEntries(body), acknowledged };
}

/** The field error of a missing or non-true acknowledgement (FEAT-SRC-03 D10). */
export const ACK_REQUIRED_ERROR: CanonicalFieldError = Object.freeze({
  field: PROHIBITED_GOODS_ACK,
  code: 'PROHIBITED_GOODS_ACK_REQUIRED',
  message: ACK_REQUIRED_MESSAGE,
});

/**
 * FEAT-SRC-03 A2 (D10): POST /orders runs the same parser plus the acknowledgement. A body with field
 * errors is refused here with the acknowledgement error among them. A body whose only problem is the
 * acknowledgement returns `acknowledged: false`, so create can check the sender origin first and report
 * its errors in the same 400, as validate does. OMS ingestion keeps `manualOrderInput`.
 */
export function createOrderInput(raw: unknown): { input: ManualOrderInput; acknowledged: boolean } {
  const { body, acknowledged } = splitAcknowledgement(raw);
  const { input, errors } = parseManualOrder(body);
  if (errors.length) throw invalid(acknowledged ? errors : [...errors, { ...ACK_REQUIRED_ERROR }]);
  return { input, acknowledged };
}

/** The canonical 400 for a list of order field errors. */
export function orderFieldErrors(fields: CanonicalFieldError[]) {
  return invalid(fields);
}

function invalid(fields: CanonicalFieldError[]) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Thông tin đơn hàng chưa hợp lệ',
    false,
    'Sửa các trường được đánh dấu rồi gửi lại',
    fields
  );
}

export function createKey(key: unknown): string {
  if (typeof key === 'string' && key.length >= 16 && key.length <= 128 && key.trim()) return key;
  throw invalid([
    { field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' },
  ]);
}
