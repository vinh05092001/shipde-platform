import type { ShipmentCreateCommand } from '@prisma/client';
import type { ShipmentCreateCommand as CommandView } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import type { CreateOutcome, LookupOutcome } from './carrier-create-gateway';

/** A claimed attempt older than this with no recorded outcome is treated as unknown (D4). */
export const CLAIM_LEASE_MS = 60_000;
/** A NOT_FOUND lookup proves "not applied" only once this long has passed since the attempt (D4). */
export const RECONCILE_WINDOW_MS = 5 * 60_000;
/** Create calls per lineage; past this an unknown outcome waits for a person (D4). */
export const MAX_ATTEMPTS = 3;
const BODY_KEYS = new Set(['version', 'carrier_account_id', 'quote_snapshot_id']);

export type CommandStatus = 'CREATING' | 'CREATED' | 'CREATE_FAILED' | 'CREATE_OUTCOME_UNKNOWN';

/** Parses POST /shipment-drafts/{id}/create: the draft version being booked and the carrier account. */
export function createCommandInput(raw: unknown) {
  const errors: CanonicalFieldError[] = [];
  const fail = (field: string, message: string, code = 'INVALID') =>
    errors.push({ field, code, message });
  const body = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : null;
  if (!body) fail('body', 'Phải là một đối tượng JSON');
  const read = (body ?? {}) as Record<string, unknown>;
  for (const key of Object.keys(read).filter((k) => !BODY_KEYS.has(k)))
    fail(key, 'Trường không được hỗ trợ', 'UNKNOWN_FIELD');
  const { version, carrier_account_id } = read;
  const versionOk =
    typeof version === 'number' &&
    Number.isSafeInteger(version) &&
    version >= 1 &&
    version <= 2_147_483_647;
  // A fraction that JSON.parse kept (1.5) is the AC-SHP-02-08 NON_INTEGER_NUMBER field error.
  const fractional =
    typeof version === 'number' && Number.isFinite(version) && !Number.isInteger(version);
  if (body && !versionOk)
    fail(
      'version',
      'Phải là số nguyên từ 1 đến 2147483647',
      fractional ? 'NON_INTEGER_NUMBER' : 'INVALID'
    );
  if (body && !isUuid(carrier_account_id)) fail('carrier_account_id', 'Phải là UUID');
  if ('quote_snapshot_id' in read && !isUuid(read.quote_snapshot_id))
    fail('quote_snapshot_id', 'Phải là UUID');
  if (errors.length)
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Thông tin tạo vận đơn chưa hợp lệ',
      false,
      'FIX_FIELDS',
      errors
    );
  return {
    version: version as number,
    ...(isUuid(read.quote_snapshot_id) && {
      quote_snapshot_id: read.quote_snapshot_id.toLowerCase(),
    }),
    carrier_account_id: (carrier_account_id as string).toLowerCase(),
  };
}

/** The reference sent to the carrier for every attempt of one command (BR-IDEM-02). */
export function clientReference(command_id: string): string {
  return `SD${command_id.replace(/-/g, '').toUpperCase()}`;
}

/** The stored result of one create call. */
export function createResult(outcome: CreateOutcome) {
  switch (outcome.kind) {
    case 'SUCCEEDED':
      return { status: 'CREATED' as const, waybill_code: outcome.waybill_code, failure_code: null };
    case 'REJECTED':
    case 'NOT_SENT':
      return {
        status: 'CREATE_FAILED' as const,
        waybill_code: null,
        failure_code: outcome.failure_code,
      };
    default:
      return { status: 'CREATE_OUTCOME_UNKNOWN' as const, waybill_code: null, failure_code: null };
  }
}

export type ReconcileStep =
  | { step: 'CREATED'; waybill_code: string }
  | { step: 'RETRY' }
  | { step: 'WAIT' }
  | { step: 'MANUAL' };

/**
 * The create-command decision table (BR-IDEM-02) for an attempt whose outcome is unknown. Found by
 * client reference confirms it; NOT_FOUND permits another attempt in the same lineage only after the
 * reconciliation window and within the attempt cap; an unanswered lookup waits; the cap or a carrier
 * without lookup means manual reconciliation. Create is never called again blindly.
 */
export function reconcileStep(
  lookup: LookupOutcome | null,
  attempt: number,
  claimed_at: Date,
  now: number
): ReconcileStep {
  // No adapter, no usable account, or a lookup the account can never make (FEAT-CAR-10 D10).
  if (lookup === null || lookup.kind === 'UNSUPPORTED') return { step: 'MANUAL' };
  if (lookup.kind === 'FOUND') return { step: 'CREATED', waybill_code: lookup.waybill_code };
  if (lookup.kind === 'UNKNOWN') return { step: 'WAIT' };
  // Inside the window a not-found proves nothing yet, whatever the attempt; FOUND may still come.
  if (now - claimed_at.getTime() < RECONCILE_WINDOW_MS) return { step: 'WAIT' };
  return attempt >= MAX_ATTEMPTS ? { step: 'MANUAL' } : { step: 'RETRY' };
}

/** True when the command needs reconciliation before anything else may happen. */
export function needsReconcile(command: ShipmentCreateCommand, now: number): boolean {
  if (command.manual_reconciliation) return false;
  if (command.status === 'CREATE_OUTCOME_UNKNOWN') return true;
  return command.status === 'CREATING' && now - command.claimed_at.getTime() >= CLAIM_LEASE_MS;
}

function nextAction(command: ShipmentCreateCommand): CommandView['next_action'] {
  switch (command.status) {
    case 'CREATED':
      return null;
    case 'CREATE_FAILED':
      return 'CREATE_NEW_DRAFT';
    case 'CREATING':
      return 'WAIT_FOR_RESULT';
    default:
      return command.manual_reconciliation ? 'MANUAL_RECONCILIATION' : 'REMOTE_RECONCILIATION';
  }
}

export function commandView(command: ShipmentCreateCommand): CommandView {
  return {
    command_id: command.id,
    draft_id: command.draft_id,
    draft_version: command.draft_version,
    carrier_account_id: command.carrier_account_id,
    client_reference: clientReference(command.id),
    status: command.status as CommandStatus,
    attempt: command.attempt,
    waybill_code: command.waybill_code,
    shipment_id: command.shipment_id,
    failure_code: command.failure_code as CommandView['failure_code'],
    next_action: nextAction(command),
    created_at: command.created_at.toISOString(),
    updated_at: command.updated_at.toISOString(),
  };
}
