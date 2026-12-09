import type { ShipmentStatusEnum } from '@prisma/client';
import type { ShipmentCarrierSwitchAccount, ShipmentCarrierSwitchPlan } from '@shipde/contracts';
import type { CreateRefusal } from '../shipment-create/shipment-create-account';
import { FINAL } from '../tracking/tracking-view';

export type SwitchStage = ShipmentCarrierSwitchPlan['stage'];
export type BlockedReason = ShipmentCarrierSwitchPlan['blocked_reason'];
export type AccountOutcome = ShipmentCarrierSwitchAccount['outcome'];

/**
 * D3: the canonical statuses before the parcel is handed to the carrier (ST-SHIPMENT READY_TO_PICK,
 * stored as DRAFT or PICKING, as FEAT-SHP-06 D7 reads them). Every other status is after pickup.
 */
export const BEFORE_PICKUP: ReadonlySet<ShipmentStatusEnum> = new Set(['DRAFT', 'PICKING']);

/**
 * D3: the switch stage from every status known for the shipment (the stored row and the status the
 * latest event reports, as /tracking derives it) and whether the shop recorded the parcel as handed
 * to the courier (a FEAT-PUP-02 HANDED_OVER handover item, which moves neither the status nor the
 * events). Any final status closes the shipment; the switch is open only when the parcel was not
 * handed over and every known status is still before pickup, so a stale row never reopens it.
 */
export function switchStage(
  statuses: readonly ShipmentStatusEnum[],
  handedOver: boolean
): SwitchStage {
  if (statuses.some((s) => FINAL.has(s))) return 'CLOSED';
  if (handedOver) return 'AFTER_PICKUP';
  if (statuses.length > 0 && statuses.every((s) => BEFORE_PICKUP.has(s))) return 'BEFORE_PICKUP';
  return 'AFTER_PICKUP';
}

/**
 * D4: what the actor may switch to, per account. The rules are the FEAT-SHP-02 create gate the
 * switch command will use: an account that is not ACTIVE with the ACTION profile and a known
 * environment is ACCOUNT_NOT_USABLE; otherwise the carrier create refusal, or READY.
 */
export function accountOutcome(usable: boolean, refusal: CreateRefusal | null): AccountOutcome {
  if (!usable || refusal === 'ENVIRONMENT_MISMATCH') return 'ACCOUNT_NOT_USABLE';
  return refusal ?? 'READY';
}

/**
 * D5: the switch decision, in a fixed precedence. A closed shipment and one past pickup are never
 * switchable: no approved exception flow exists in Ship Dễ yet (catalog FEAT-SHP-07), so after pickup
 * there is no override. Then write scope over the shipment's order, then a READY account.
 */
export function switchDecision(
  stage: SwitchStage,
  writable: boolean,
  accounts: readonly Pick<ShipmentCarrierSwitchAccount, 'outcome'>[]
): { switchable: boolean; blocked_reason: BlockedReason } {
  const blocked = (blocked_reason: Exclude<BlockedReason, null>) => ({
    switchable: false,
    blocked_reason,
  });
  if (stage === 'CLOSED') return blocked('SHIPMENT_CLOSED');
  if (stage === 'AFTER_PICKUP') return blocked('AFTER_PICKUP');
  if (!writable) return blocked('SCOPE_READ_ONLY');
  if (!accounts.some((a) => a.outcome === 'READY')) return blocked('NO_USABLE_ACCOUNT');
  return { switchable: true, blocked_reason: null };
}
