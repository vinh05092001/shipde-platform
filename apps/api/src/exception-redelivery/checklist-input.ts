import { isUuid } from '../orders/order-input';
import { type FieldError, MAX_VERSION, invalid } from './redelivery-input';
import { MANUAL_CHECKLIST } from './redelivery-rules';

export type StepCode = (typeof MANUAL_CHECKLIST)[number]['code'];
export type StepInput = { version: number; step: StepCode; carrier_reference: string | null };

/** The one step that records the carrier's reference (D11). */
export const REFERENCE_STEP: StepCode = 'RECORD_CARRIER_REFERENCE';
export const STEP_CODES: readonly StepCode[] = MANUAL_CHECKLIST.map((item) => item.code);
/** Bounded by the carrier_reference column (VARCHAR(64)). */
export const REFERENCE_MAX = 64;
const KEYS = new Set(['version', 'step', 'carrier_reference']);
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/;

/** The request version a caller saw: an integer 1..2^31-1 (the column type). */
function isVersion(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= MAX_VERSION
  );
}

/** A trimmed, non-blank reference of at most 64 code points without control characters, or null. */
function reference(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const length = [...text].length;
  return length >= 1 && length <= REFERENCE_MAX && !CONTROL.test(text) ? text : null;
}

/**
 * D11: a tick is exactly `version`, `step` and, for RECORD_CARRIER_REFERENCE only, the carrier's
 * reference. Anything else is 400 naming the field, never echoing the value.
 */
export function stepInput(body: unknown): StepInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    invalid([{ field: 'body', code: 'REQUIRED', message: 'Cần nội dung JSON dạng đối tượng' }]);
  const record = body as Record<string, unknown>;
  const fields: FieldError[] = [];
  if (Object.keys(record).some((key) => !KEYS.has(key)))
    fields.push({ field: 'body', code: 'UNKNOWN_FIELD', message: 'Có trường không được hỗ trợ' });
  if (!isVersion(record.version))
    fields.push({ field: 'version', code: 'INVALID', message: 'Phải là số nguyên từ 1' });
  const step = STEP_CODES.find((code) => code === record.step);
  if (!step) fields.push({ field: 'step', code: 'INVALID', message: 'Bước không hợp lệ' });
  const given = Object.hasOwn(record, 'carrier_reference');
  const ref = reference(record.carrier_reference);
  if (step && step !== REFERENCE_STEP && given)
    fields.push({
      field: 'carrier_reference',
      code: 'NOT_ALLOWED',
      message: 'Chỉ bước ghi mã tiếp nhận nhận mã của hãng',
    });
  if (step === REFERENCE_STEP && ref === null)
    fields.push({
      field: 'carrier_reference',
      code: given ? 'INVALID' : 'REQUIRED',
      message: `Cần mã tiếp nhận từ 1 đến ${REFERENCE_MAX} ký tự`,
    });
  if (fields.length) invalid(fields);
  return {
    version: record.version as number,
    step: step as StepCode,
    carrier_reference: step === REFERENCE_STEP ? ref : null,
  };
}

/** A redelivery request id from the path: a UUID in any case, else null (answered 404, never 400). */
export function requestId(raw: unknown): string | null {
  return isUuid(raw) ? raw.toLowerCase() : null;
}
