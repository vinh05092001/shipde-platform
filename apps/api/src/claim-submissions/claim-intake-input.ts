import { createHash } from 'node:crypto';
import type { ShipmentStatusEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';

export const CLAIM_TYPES = ['LOST', 'DAMAGED', 'FEE', 'COD'] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];
const KEY = /^[\x20-\x7e]{16,128}$/;
const FIELDS = new Set([
  'shipment_id',
  'claim_type',
  'requested_amount_vnd',
  'note',
  'discrepancy_id',
]);
const CONTROL = /[\x00-\x1f\x7f-\x9f]/;
export const FINANCIAL_FINDINGS = {
  FEE: ['D1_WEIGHT', 'D2_FREIGHT', 'D3_SURCHARGE', 'D4_DUPLICATE'],
  COD: ['D5_COD_MISMATCH', 'D6_OVERDUE_COD'],
} as const;

export function badIntake(field: string, code = 'INVALID_VALUE'): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Yêu cầu mở hồ sơ khiếu nại không hợp lệ',
    false,
    undefined,
    [{ field, code, message: 'Kiểm tra trường này' }]
  );
}

export function intakeInput(raw: unknown, key: unknown) {
  if (typeof key !== 'string' || !KEY.test(key) || !key.trim()) badIntake('Idempotency-Key');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) badIntake('body');
  const body = raw as Record<string, unknown>;
  if (Object.keys(body).some((name) => !FIELDS.has(name))) badIntake('body', 'UNKNOWN_FIELD');
  const { shipment_id, claim_type, requested_amount_vnd, discrepancy_id } = body;
  if (typeof shipment_id !== 'string' || !isUuid(shipment_id)) badIntake('shipment_id');
  if (typeof claim_type !== 'string' || !CLAIM_TYPES.includes(claim_type as ClaimType))
    badIntake('claim_type');
  if (
    typeof requested_amount_vnd !== 'number' ||
    !Number.isSafeInteger(requested_amount_vnd) ||
    requested_amount_vnd <= 0
  )
    badIntake('requested_amount_vnd');
  if (
    discrepancy_id !== undefined &&
    (typeof discrepancy_id !== 'string' || !isUuid(discrepancy_id))
  )
    badIntake('discrepancy_id');
  if ((claim_type === 'FEE' || claim_type === 'COD') && !discrepancy_id)
    badIntake('discrepancy_id', 'REQUIRED');
  if (body.note !== undefined && (typeof body.note !== 'string' || CONTROL.test(body.note)))
    badIntake('note');
  const note = typeof body.note === 'string' ? body.note.normalize('NFC').trim() : '';
  if ([...note].length > 500) badIntake('note', 'TOO_LONG');
  return {
    key,
    shipment_id: shipment_id.toLowerCase(),
    claim_type: claim_type as ClaimType,
    requested_amount_vnd,
    discrepancy_id: typeof discrepancy_id === 'string' ? discrepancy_id.toLowerCase() : null,
    note: note || null,
  };
}

export type IntakeInput = ReturnType<typeof intakeInput>;

export function intakeHash(input: IntakeInput) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'claim-intake:v1',
        input.shipment_id,
        input.claim_type,
        input.requested_amount_vnd,
        input.discrepancy_id,
        input.note,
      ])
    )
    .digest('hex');
}

/** Conservative slice A: a delivery/return status alone never proves an issue. */
export function intakeEligible(
  type: ClaimType,
  stored: ShipmentStatusEnum,
  tracked: ShipmentStatusEnum,
  financialFinding: boolean,
  returnIssue: string | null
) {
  if (stored === 'CANCELLED' || tracked === 'CANCELLED') return false;
  if (type === 'LOST')
    return tracked === 'LOST' || (tracked === 'RETURNED' && returnIssue === 'MISSING_ITEM');
  if (type === 'DAMAGED')
    return tracked === 'DAMAGED' || (tracked === 'RETURNED' && returnIssue === 'DAMAGED');
  return (tracked === 'DELIVERED' || tracked === 'RETURNED') && financialFinding;
}
