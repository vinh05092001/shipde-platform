import { createHash } from 'node:crypto';
import type { ShipmentStatusEnum } from '@prisma/client';
import { CanonicalPermissionCode } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import type { FailureCode } from './cancel-gateway';

/** RBAC matrix "Cancel/redeliver" (D2). */
export const CANCEL_PERMISSION = CanonicalPermissionCode.SHIPMENT_CANCEL_REDELIVER;

/** Reasons an operator picks; free text is never stored (D3). Same list as the migration CHECK. */
export const REASON_CODES = [
  'CUSTOMER_REQUEST',
  'WRONG_INFORMATION',
  'OUT_OF_STOCK',
  'DUPLICATE',
  'OTHER',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

/** Request states (D4). Same list as the migration CHECK. */
export const CANCEL_STATUSES = [
  'PENDING',
  'CANCELLED',
  'REJECTED',
  'OUTCOME_UNKNOWN',
  'MANUAL_REQUIRED',
] as const;
export type CancelStatus = (typeof CANCEL_STATUSES)[number];
/** At most one of these per shipment (partial unique index). */
export const OPEN_STATUSES: CancelStatus[] = ['PENDING', 'OUTCOME_UNKNOWN'];

/** Before pickup only (BR-SHP-01, RBAC "Cancel after pickup: normally prohibited"). */
export const CANCELLABLE: readonly ShipmentStatusEnum[] = ['DRAFT', 'PICKING'];

/** What the caller should do next with a recorded outcome. */
export const NEXT_ACTION: Record<CancelStatus, string> = {
  PENDING: 'RETRY_SAME_KEY_LATER',
  CANCELLED: 'NONE',
  REJECTED: 'NONE',
  OUTCOME_UNKNOWN: 'RETRY_SAME_KEY',
  MANUAL_REQUIRED: 'CANCEL_ON_CARRIER_PORTAL',
};

export type CancelInput = { confirm: true; reason_code: ReasonCode };
export type { FailureCode };

function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu hủy vận đơn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

/** Idempotency-Key: 16 to 128 code points, not blank (same rule as the shipment draft create). */
export function cancelKey(key: unknown): string {
  if (typeof key === 'string' && key.trim() && [...key].length >= 16 && [...key].length <= 128)
    return key;
  return invalid([
    { field: 'Idempotency-Key', code: 'INVALID', message: 'Cần khóa từ 16 đến 128 ký tự' },
  ]);
}

/** Closed body: `confirm` must be the literal true and `reason_code` one of REASON_CODES (D3). */
export function cancelInput(body: unknown): CancelInput {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    return invalid([{ field: 'body', code: 'INVALID', message: 'Cần một đối tượng JSON' }]);
  const record = body as Record<string, unknown>;
  const fields: CanonicalFieldError[] = [];
  for (const key of Object.keys(record))
    if (key !== 'confirm' && key !== 'reason_code')
      fields.push({ field: key, code: 'UNKNOWN_FIELD', message: 'Trường không được hỗ trợ' });
  if (record.confirm !== true)
    fields.push({
      field: 'confirm',
      code: 'CONFIRMATION_REQUIRED',
      message: 'Cần xác nhận hủy vận đơn',
    });
  const reason = record.reason_code;
  if (typeof reason !== 'string' || !(REASON_CODES as readonly string[]).includes(reason))
    fields.push({ field: 'reason_code', code: 'INVALID', message: 'Lý do hủy không hợp lệ' });
  if (fields.length) invalid(fields);
  return { confirm: true, reason_code: reason as ReasonCode };
}

/** Hash of the command: the shipment (lower-case id) and the reason; a replay must match it. */
export function requestHash(shipment_id: string, input: CancelInput): string {
  const text = JSON.stringify([shipment_id.toLowerCase(), input.reason_code]);
  return createHash('sha256').update(text).digest('hex');
}
