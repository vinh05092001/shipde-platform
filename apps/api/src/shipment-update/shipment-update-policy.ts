import type { ShipmentUpdateCommand } from '@prisma/client';
import type { ShipmentUpdateCommand as UpdateView } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { CLAIM_LEASE_MS } from '../shipment-create/shipment-create-policy';
import { updateDraftInput } from '../shipment-drafts/shipment-draft-input';
import type { UpdateOutcome } from './carrier-update-gateway';

/**
 * Fields whose change can move the carrier fee (BR-SHP-02, D3): weight and size (chargeable
 * weight), COD and declared value (COD and insurance fees) and the fee payer (who is charged and
 * what the carrier collects). Only the note is not price-affecting.
 */
export const PRICE_FIELDS: readonly string[] = [
  'weight_gram',
  'length_cm',
  'width_cm',
  'height_cm',
  'declared_value_vnd',
  'cod_vnd',
  'fee_payer',
];
export type UpdateStatus = 'UPDATING' | 'UPDATED' | 'UPDATE_FAILED' | 'UPDATE_OUTCOME_UNKNOWN';
export const OPEN_STATUSES: UpdateStatus[] = ['UPDATING', 'UPDATE_OUTCOME_UNKNOWN'];

function invalid(fields: CanonicalFieldError[]): never {
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Thông tin sửa vận đơn chưa hợp lệ',
    false,
    'FIX_FIELDS',
    fields
  );
}

/**
 * Parses POST /shipment-drafts/{id}/update: the draft fields of FEAT-SHP-01 PATCH plus the
 * optional `confirm_requote`. A number JSON.parse kept fractional (1.5) is NON_INTEGER_NUMBER.
 */
export function updateCommandInput(raw: unknown) {
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...raw } : raw;
  const record = body as Record<string, unknown>;
  const errors: CanonicalFieldError[] = [];
  let confirm_requote = false;
  if (body !== raw && Object.hasOwn(record, 'confirm_requote')) {
    if (typeof record.confirm_requote === 'boolean') confirm_requote = record.confirm_requote;
    else
      errors.push({
        field: 'confirm_requote',
        code: 'INVALID',
        message: 'Phải là true hoặc false',
      });
    delete record.confirm_requote;
  }
  let parsed: ReturnType<typeof updateDraftInput>;
  try {
    parsed = updateDraftInput(body);
  } catch (error) {
    if (!(error instanceof CanonicalApiException) || !error.fields) throw error;
    const value = (name: string) => (body === raw ? undefined : record[name]);
    const fields = error.fields.map((f) => {
      const v = value(f.field);
      return typeof v === 'number' && Number.isFinite(v) && !Number.isInteger(v)
        ? { ...f, code: 'NON_INTEGER_NUMBER' }
        : f;
    });
    return invalid([...fields, ...errors]);
  }
  if (errors.length) invalid(errors);
  return { ...parsed, confirm_requote };
}

export const priceAffecting = (changed: readonly string[]) =>
  changed.some((name) => PRICE_FIELDS.includes(name));

/** 409 before anything is written: a price-affecting change needs the operator's confirmation. */
export function requoteRequired(changed: readonly string[]): never {
  throw new CanonicalApiException(
    409,
    'REQUOTE_REQUIRED',
    'Thay đổi này làm thay đổi phí vận chuyển; xác nhận báo giá lại trước khi gửi',
    false,
    'CONFIRM_REQUOTE',
    undefined,
    undefined,
    { price_affecting_fields: changed.filter((name) => PRICE_FIELDS.includes(name)) }
  );
}

/** The stored result of one carrier update call. */
export function updateResult(outcome: UpdateOutcome, price_affecting: boolean) {
  switch (outcome.kind) {
    case 'SUCCEEDED':
      return {
        status: 'UPDATED' as const,
        // A fee is kept only for a price-affecting change; otherwise the old fee still stands.
        fee_vnd: price_affecting && outcome.fee_vnd !== null ? BigInt(outcome.fee_vnd) : null,
        failure_code: null,
      };
    case 'REJECTED':
    case 'NOT_SENT':
      return {
        status: 'UPDATE_FAILED' as const,
        fee_vnd: null,
        failure_code: outcome.failure_code,
      };
    default:
      return { status: 'UPDATE_OUTCOME_UNKNOWN' as const, fee_vnd: null, failure_code: null };
  }
}

/** Integer VND read back from BIGINT; out of the safe range is a data fault (fail closed). */
function vnd(value: bigint | null): number | null {
  if (value === null) return null;
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('fee out of range');
  return Number(value);
}

function requoteStatus(command: ShipmentUpdateCommand): UpdateView['requote_status'] {
  if (!command.price_affecting) return 'NOT_NEEDED';
  if (command.status !== 'UPDATED') return 'PENDING';
  return command.fee_vnd === null ? 'REQUOTE_REQUIRED' : 'REQUOTED';
}

function nextAction(command: ShipmentUpdateCommand, now: number): UpdateView['next_action'] {
  switch (command.status) {
    case 'UPDATING':
      // A request that died after the claim leaves no outcome; the reconciler records it (A2 D12).
      return now - command.created_at.getTime() < CLAIM_LEASE_MS
        ? 'WAIT_FOR_RESULT'
        : 'REMOTE_RECONCILIATION';
    case 'UPDATE_OUTCOME_UNKNOWN':
      // A2 D11: the background lookup is still pending unless it handed the update to a person.
      return command.manual_reconciliation ? 'MANUAL_RECONCILIATION' : 'REMOTE_RECONCILIATION';
    case 'UPDATED':
      return requoteStatus(command) === 'REQUOTE_REQUIRED' ? 'REQUOTE' : null;
    default:
      return null;
  }
}

export function updateView(command: ShipmentUpdateCommand, now = Date.now()): UpdateView {
  return {
    command_id: command.id,
    draft_id: command.draft_id,
    base_version: command.base_version,
    new_version: command.new_version,
    status: command.status as UpdateStatus,
    changed_fields: [...command.changed_fields] as UpdateView['changed_fields'],
    price_affecting: command.price_affecting,
    requote_status: requoteStatus(command),
    fee_vnd: vnd(command.fee_vnd),
    failure_code: command.failure_code as UpdateView['failure_code'],
    next_action: nextAction(command, now),
    created_at: command.created_at.toISOString(),
    updated_at: command.updated_at.toISOString(),
  };
}
