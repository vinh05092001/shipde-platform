import { createHash } from 'node:crypto';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { ADJUSTMENT_UNITS } from './usage-ledger';

/**
 * D10 (review-0912 P1-4): only a platform admin adjusts, so every reason is open to it, including
 * GOODWILL, the Ship Dễ concession.
 */
export const ADJUSTMENT_REASONS = ['AUDIT_REVERSED', 'DUPLICATE_WAYBILL', 'CORRECTION', 'GOODWILL'];
/** D12: 16–128 printable ASCII characters without space. */
const KEY = /^[\x21-\x7e]{16,128}$/;
const FIELDS = new Set(['billable_event_id', 'kind', 'reason_code', 'note']);
/** P1-4: the operator's explanation, kept on the audit row: 10–500 characters, no control characters. */
export const NOTE_MIN = 10;
export const NOTE_MAX = 500;
const hasControl = (text: string) =>
  [...text].some((c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f);
/**
 * Review 6c4a P1: the note lands verbatim in the shop's audit log, so a note the shared log redactor
 * would change (a bearer token, `password: …`, `api_key=…`, a credential URI) is refused rather than
 * silently rewritten, so the operator sees it and rewrites the note.
 */
const CREDENTIAL_SHAPE =
  /(?:password|passwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|api[_-]?account|credential|auth(?:orization)?)[\w-]*["']?\s*[:=]|\bbearer\s+\S|[a-z][a-z0-9+.-]*:\/\/[^\s/@]*:[^\s/@]*@/i;
/**
 * Review 7d17: refuse on the shape of a credential (a secret keyword followed by `:` or `=`, quoted or
 * not, a bearer token, or a URI with a user:password part) rather than on whether the log redactor
 * happens to rewrite the text, so spacing or quoting inside the value cannot slip a secret through.
 */
const hasCredential = (text: string) =>
  CREDENTIAL_SHAPE.test(text) || redactSensitiveData(text) !== text;

export type AdjustmentKind = 'WAIVER' | 'REINSTATEMENT';
export interface AdjustmentInput {
  billable_event_id: string;
  kind: AdjustmentKind;
  reason_code: string;
  note: string;
  key: string;
}

type Field = { field: string; code: string };

function invalid(fields: Field[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu điều chỉnh phí sử dụng không hợp lệ',
    false,
    undefined,
    fields.map((f) => ({ ...f, message: 'Kiểm tra trường này' }))
  );
}

/** Field names and codes only: a submitted value never enters an error. */
function check(record: Record<string, unknown>, field: string, ok: boolean, fields: Field[]) {
  if (ok) return;
  fields.push({ field, code: record[field] === undefined ? 'REQUIRED' : 'INVALID_VALUE' });
}

/**
 * D9/D10/D12: the closed body `{ billable_event_id, kind, reason_code, note }` and the
 * Idempotency-Key header, validated together after authorization so every bad field is named at once.
 */
export function adjustmentInput(body: unknown, key: unknown): AdjustmentInput {
  const fields: Field[] = [];
  if (typeof key !== 'string' || !KEY.test(key))
    fields.push({
      field: 'Idempotency-Key',
      code: key === undefined ? 'REQUIRED' : 'INVALID_VALUE',
    });
  if (!body || typeof body !== 'object' || Array.isArray(body))
    invalid([...fields, { field: 'body', code: 'INVALID_TYPE' }]);
  const record = body as Record<string, unknown>;
  for (const name of Object.keys(record))
    if (!FIELDS.has(name)) fields.push({ field: 'body', code: 'UNKNOWN_FIELD' });
  const { billable_event_id: id, kind, reason_code: reason, note } = record;
  check(record, 'billable_event_id', isUuid(id), fields);
  check(record, 'kind', typeof kind === 'string' && Object.hasOwn(ADJUSTMENT_UNITS, kind), fields);
  check(
    record,
    'reason_code',
    typeof reason === 'string' && ADJUSTMENT_REASONS.includes(reason),
    fields
  );
  const text = typeof note === 'string' ? note.trim() : '';
  // Review 6c4a P2: counted in code points, as the OpenAPI minLength/maxLength are.
  const length = [...text].length;
  check(
    record,
    'note',
    length >= NOTE_MIN && length <= NOTE_MAX && !hasControl(text) && !hasCredential(text),
    fields
  );
  if (fields.length) invalid(fields);
  return {
    billable_event_id: (id as string).toLowerCase(),
    kind: kind as AdjustmentKind,
    reason_code: reason as string,
    note: text,
    key: key as string,
  };
}

/** D12: what the key is bound to; the same key for another request is IDEMPOTENCY_CONFLICT. */
export function adjustmentRequestHash(input: Omit<AdjustmentInput, 'key'>): string {
  // v2 binds the note too; the length prefix keeps the free text from forging another field.
  const head = `${input.billable_event_id}:${input.kind}:${input.reason_code}`;
  return createHash('sha256')
    .update(`billing-adjustment:v2:${head}:${input.note.length}:${input.note}`)
    .digest('hex');
}

/**
 * D11: a charge's net units are 1 − waivers + reinstatements and stay 0 or 1. A WAIVER needs net 1,
 * a REINSTATEMENT net 0; the result is the net after the adjustment, or null when it is refused.
 */
export function netAfter(kind: AdjustmentKind, waivers: number, reinstatements: number) {
  const net = 1 - waivers + reinstatements;
  if (kind === 'WAIVER') return net === 1 ? 0 : null;
  return net === 0 ? 1 : null;
}
