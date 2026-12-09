import type { ShipmentUpdateCommand } from '@prisma/client';
import { CLAIM_LEASE_MS, RECONCILE_WINDOW_MS } from '../shipment-create/shipment-create-policy';
import type { DraftContent } from '../shipment-drafts/shipment-draft-input';
import type { UpdateLookupOutcome } from './carrier-update-gateway';
import type { UpdateResult } from './shipment-update-outcome';
import { updateResult } from './shipment-update-policy';

/** What one lookup proves about an unknown update (FEAT-SHP-05 A2 D11). */
export type ReconcileStep =
  | { step: 'APPLIED'; fee_vnd: number | null }
  | { step: 'NOT_APPLIED' }
  | { step: 'WAIT' }
  | { step: 'MANUAL' };

/**
 * D11 decision table over the command's changed fields only. `lookup` null means no lookup was
 * possible (no adapter, no usable account): a person decides. The new values everywhere is applied;
 * the old values everywhere is not applied once the reconcile window has passed (a slow carrier may
 * still apply it before); anything else (a mix, a missing field, a value matching neither) means the
 * parcel was changed elsewhere, so a person decides. An unanswered lookup waits for the next tick.
 */
export function reconcileStep(
  lookup: UpdateLookupOutcome | null,
  changed: readonly string[],
  before: DraftContent,
  after: DraftContent,
  sent_at: Date,
  now: number
): ReconcileStep {
  if (!lookup || lookup.kind === 'UNSUPPORTED') return { step: 'MANUAL' };
  if (lookup.kind !== 'FOUND') return { step: 'WAIT' };
  // FEAT-CAR-10 D11: a cleared note is stored as null but may read back as "": they are equal.
  const same = (name: string, a: unknown, b: unknown) =>
    name === 'note' ? (a ?? '') === (b ?? '') : a === b;
  const shows = (content: DraftContent) =>
    changed.every(
      (name) =>
        Object.hasOwn(lookup.content, name) &&
        same(name, lookup.content[name as keyof DraftContent], content[name as keyof DraftContent])
    );
  if (shows(after)) return { step: 'APPLIED', fee_vnd: lookup.fee_vnd };
  if (!shows(before)) return { step: 'MANUAL' };
  return now - sent_at.getTime() < RECONCILE_WINDOW_MS ? { step: 'WAIT' } : { step: 'NOT_APPLIED' };
}

/** The stored result of a settling step; an applied update keeps a fee under the A1 rule (D7). */
export function stepResult(
  step: Extract<ReconcileStep, { step: 'APPLIED' | 'NOT_APPLIED' }>,
  price_affecting: boolean
): UpdateResult {
  if (step.step === 'APPLIED')
    return updateResult({ kind: 'SUCCEEDED', fee_vnd: step.fee_vnd }, price_affecting);
  return { status: 'UPDATE_FAILED', fee_vnd: null, failure_code: 'UPDATE_NOT_APPLIED' };
}

/** True when the reconciler should look at the command: unknown, or a call abandoned past its lease. */
export function needsUpdateReconcile(command: ShipmentUpdateCommand, now: number): boolean {
  if (command.manual_reconciliation) return false;
  if (command.status === 'UPDATE_OUTCOME_UNKNOWN') return true;
  return command.status === 'UPDATING' && now - command.created_at.getTime() >= CLAIM_LEASE_MS;
}
