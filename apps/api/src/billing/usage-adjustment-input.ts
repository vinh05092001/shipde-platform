import { createHash } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { ADJUSTMENT_UNITS } from './usage-ledger';

/** D10: the reasons a shop may give; GOODWILL is a Ship Dễ concession, refused here. */
export const SHOP_ADJUSTMENT_REASONS = ['AUDIT_REVERSED', 'DUPLICATE_WAYBILL', 'CORRECTION'];
/** D12: 16–128 printable ASCII characters without space. */
const KEY = /^[\x21-\x7e]{16,128}$/;
const FIELDS = new Set(['billable_event_id', 'kind', 'reason_code']);

export type AdjustmentKind = 'WAIVER' | 'REINSTATEMENT';
export interface AdjustmentInput {
  billable_event_id: string;
  kind: AdjustmentKind;
  reason_code: string;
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
 * D9/D10/D12: the closed body `{ billable_event_id, kind, reason_code }` and the Idempotency-Key
 * header, validated together after authorization so every bad field is named at once.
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
  const { billable_event_id: id, kind, reason_code: reason } = record;
  check(record, 'billable_event_id', isUuid(id), fields);
  check(record, 'kind', typeof kind === 'string' && Object.hasOwn(ADJUSTMENT_UNITS, kind), fields);
  check(
    record,
    'reason_code',
    typeof reason === 'string' && SHOP_ADJUSTMENT_REASONS.includes(reason),
    fields
  );
  if (fields.length) invalid(fields);
  return {
    billable_event_id: (id as string).toLowerCase(),
    kind: kind as AdjustmentKind,
    reason_code: reason as string,
    key: key as string,
  };
}

/** D12: what the key is bound to; the same key for another request is IDEMPOTENCY_CONFLICT. */
export function adjustmentRequestHash(input: Omit<AdjustmentInput, 'key'>): string {
  return createHash('sha256')
    .update(`billing-adjustment:v1:${input.billable_event_id}:${input.kind}:${input.reason_code}`)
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
