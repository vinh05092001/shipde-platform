import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { FEE_PAYERS, isUuid, type FeePayer } from '../orders/order-input';

/** The editable content of a draft version (D6). Money is integer VND, weight grams, sizes cm. */
export type DraftContent = {
  weight_gram: number;
  length_cm: number | null;
  width_cm: number | null;
  height_cm: number | null;
  declared_value_vnd: number;
  cod_vnd: number;
  fee_payer: FeePayer;
  note: string | null;
};
/** Content as copied from an order: a legacy order may lack a weight or a payer. */
export type BaseContent = Omit<DraftContent, 'fee_payer'> & { fee_payer: FeePayer | null };
type Patch = Partial<DraftContent>;

const SCALARS = ['weight_gram', 'declared_value_vnd', 'cod_vnd', 'fee_payer', 'note'] as const;
const DIMENSIONS = ['length_cm', 'width_cm', 'height_cm'] as const;
const CONTENT: readonly string[] = [...SCALARS, ...DIMENSIONS];
const CREATE_KEYS = new Set(['source_order_id', ...CONTENT]);
const UPDATE_KEYS = new Set(['version', ...CONTENT]);
const NOTE_MAX = 500;

function invalid(fields: CanonicalFieldError[]) {
  return new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Thông tin bản nháp vận đơn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

class Reader {
  readonly errors: CanonicalFieldError[] = [];

  fail(field: string, message: string, code = 'INVALID') {
    this.errors.push({ field, code, message });
  }

  int(value: unknown, field: string, min: number, max = Number.MAX_SAFE_INTEGER): number {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max)
      return value;
    this.fail(field, `Phải là số nguyên từ ${min} đến ${max}`);
    return min;
  }

  /** Null clears the note. Text is NFC-normalised, never trimmed, and counted in code points. */
  note(value: unknown): string | null {
    if (value === null) return null;
    if (typeof value !== 'string' || value.trim() === '') {
      this.fail('note', 'Ghi chú phải là chuỗi có nội dung hoặc null');
      return null;
    }
    const text = value.normalize('NFC');
    if ([...text].length > NOTE_MAX) this.fail('note', `Tối đa ${NOTE_MAX} ký tự`);
    return text;
  }

  body(raw: unknown, allowed: Set<string>): Record<string, unknown> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      this.fail('body', 'Phải là một đối tượng JSON');
      return {};
    }
    for (const key of Object.keys(raw).filter((k) => !allowed.has(k)))
      this.fail(key, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
    return raw as Record<string, unknown>;
  }

  /** Reads the content fields present in the body. Dimensions travel together: all three or none. */
  patch(body: Record<string, unknown>): Patch {
    const out: Patch = {};
    const has = (key: string) => Object.hasOwn(body, key);
    if (has('weight_gram')) out.weight_gram = this.int(body.weight_gram, 'weight_gram', 1, 1e6);
    if (has('declared_value_vnd'))
      out.declared_value_vnd = this.int(body.declared_value_vnd, 'declared_value_vnd', 0);
    if (has('cod_vnd')) out.cod_vnd = this.int(body.cod_vnd, 'cod_vnd', 0);
    if (has('fee_payer')) {
      const payer = FEE_PAYERS.find((p) => p === body.fee_payer);
      if (payer) out.fee_payer = payer;
      else this.fail('fee_payer', 'Chọn SHOP, RECIPIENT hoặc OTHER');
    }
    if (has('note')) out.note = this.note(body.note);
    const given = DIMENSIONS.filter(has);
    if (given.length === 0) return out;
    const allNull = DIMENSIONS.every((key) => body[key] === null);
    if (given.length !== 3 || (!allNull && DIMENSIONS.some((key) => body[key] === null))) {
      this.fail('dimensions', 'Nhập đủ dài, rộng, cao hoặc đặt cả ba là null');
      return out;
    }
    for (const key of DIMENSIONS) out[key] = allNull ? null : this.int(body[key], key, 1, 1000);
    return out;
  }
}

/** Parses POST /shipment-drafts: the source order plus optional overrides of the copied content. */
export function createDraftInput(raw: unknown) {
  const r = new Reader();
  const body = r.body(raw, CREATE_KEYS);
  let source_order_id = '';
  if (isUuid(body.source_order_id)) source_order_id = body.source_order_id.toLowerCase();
  else r.fail('source_order_id', 'Phải là UUID');
  const overrides = r.patch(body);
  if (r.errors.length) throw invalid(r.errors);
  return { source_order_id, overrides };
}

/** Parses PATCH /shipment-drafts/{id}: the version the edit started from and at least one change. */
export function updateDraftInput(raw: unknown) {
  const r = new Reader();
  const body = r.body(raw, UPDATE_KEYS);
  const version = r.int(body.version, 'version', 1, 2_147_483_647);
  const changes = r.patch(body);
  if (!r.errors.length && !CONTENT.some((key) => Object.hasOwn(body, key)))
    r.fail('body', 'Cần thay đổi ít nhất một trường', 'NO_CHANGES');
  if (r.errors.length) throw invalid(r.errors);
  return { version, changes };
}

/** Applies a patch over the current content and checks what an order alone may not provide. */
export function mergeContent(base: BaseContent, patch: Patch): DraftContent {
  const merged = { ...base, ...patch };
  const errors: CanonicalFieldError[] = [];
  const weight = merged.weight_gram;
  if (!Number.isSafeInteger(weight) || weight < 1 || weight > 1e6)
    errors.push({ field: 'weight_gram', code: 'REQUIRED', message: 'Đơn gốc chưa có cân nặng' });
  if (merged.fee_payer === null)
    errors.push({ field: 'fee_payer', code: 'REQUIRED', message: 'Đơn gốc chưa có người trả phí' });
  for (const key of ['declared_value_vnd', 'cod_vnd'] as const)
    if (!Number.isSafeInteger(merged[key]) || merged[key] < 0)
      errors.push({ field: key, code: 'INVALID', message: 'Số tiền VND không hợp lệ' });
  if (errors.length) throw invalid(errors);
  return { ...merged, fee_payer: merged.fee_payer as FeePayer };
}

/** A PATCH whose values equal the current version changes nothing: 400, no new version (D3). */
export function noChanges(): never {
  throw invalid([
    { field: 'body', code: 'NO_CHANGES', message: 'Cần thay đổi ít nhất một trường' },
  ]);
}

/** Changed content field names only, for the audit trail; values (the note) never leave. */
export function changedFields(before: DraftContent, after: DraftContent): string[] {
  return CONTENT.filter(
    (key) => before[key as keyof DraftContent] !== after[key as keyof DraftContent]
  );
}

export function draftKey(key: unknown): string {
  if (typeof key === 'string' && key.trim() && [...key].length >= 16 && [...key].length <= 128)
    return key;
  throw invalid([
    { field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' },
  ]);
}
