import type { ExceptionCaseStatusEnum, ShipmentStatusEnum } from '@prisma/client';
import type { CapabilityDecision } from '../carrier-capabilities/capability-check';
import { orderInScope, type OrderOrigin, type OrderScopes } from '../orders/order-scope';

/** The migration's path and status CHECK lists hold exactly these values. */
export type RedeliveryPath = 'CARRIER_COMMAND' | 'MANUAL_CHECKLIST';
export type RedeliveryStatus = 'PENDING_DISPATCH' | 'CHECKLIST_OPEN' | 'CHECKLIST_DONE';
/** Open requests; the migration's partial unique index allows one per case. */
export const OPEN_STATUSES: readonly RedeliveryStatus[] = ['PENDING_DISPATCH', 'CHECKLIST_OPEN'];

/** D4: finished or returning cases take no redelivery. */
export const CLOSED: ReadonlySet<ExceptionCaseStatusEnum> = new Set([
  'RESCUED',
  'RETURNING',
  'RETURNED',
  'UNRESOLVED',
]);
/** A reattempt is already asked for or awaited. */
export const REATTEMPTING: ReadonlySet<ExceptionCaseStatusEnum> = new Set([
  'REATTEMPT_REQUESTED',
  'WAITING_REATTEMPT',
]);
/** A shipment the carrier still holds for delivery (state machine: DELIVERY_FAILED -> redelivery). */
const REDELIVERABLE: ReadonlySet<ShipmentStatusEnum> = new Set(['IN_TRANSIT', 'OUT_FOR_DELIVERY']);

/** D6: the manual checklist, in order. Codes are stable; labels are for display. */
export const MANUAL_CHECKLIST = Object.freeze([
  { code: 'CONTACT_CARRIER', label: 'Liên hệ hãng vận chuyển yêu cầu giao lại theo mã vận đơn' },
  { code: 'CONFIRM_RECIPIENT', label: 'Xác nhận với người nhận thời gian và địa chỉ giao lại' },
  { code: 'RECORD_CARRIER_REFERENCE', label: 'Ghi lại mã tiếp nhận hoặc người tiếp nhận của hãng' },
  { code: 'MONITOR_NEXT_ATTEMPT', label: 'Theo dõi lần giao tiếp theo trên hành trình vận đơn' },
] as const);

export type CaseFacts = {
  exception_type: string;
  status: ExceptionCaseStatusEnum;
  version: number;
  shipment_status: ShipmentStatusEnum;
};

export type Refusal =
  | { code: 'REDELIVERY_NOT_APPLICABLE' }
  | { code: 'CASE_CLOSED' }
  | { code: 'REDELIVERY_ALREADY_OPEN' }
  | { code: 'VERSION_CONFLICT'; current_version: number };

/**
 * D4 state checks, in order: only a DELIVERY_FAIL case of a shipment still out for delivery can be
 * redelivered; a closed case, one with an open request or a reattempt under way refuses; otherwise
 * `version` must be the case version the caller confirmed. Null means the request may proceed.
 */
export function refusal(
  facts: CaseFacts,
  version: number,
  hasOpenRequest: boolean
): Refusal | null {
  if (facts.exception_type !== 'DELIVERY_FAIL') return { code: 'REDELIVERY_NOT_APPLICABLE' };
  if (CLOSED.has(facts.status)) return { code: 'CASE_CLOSED' };
  if (hasOpenRequest || REATTEMPTING.has(facts.status)) return { code: 'REDELIVERY_ALREADY_OPEN' };
  if (!REDELIVERABLE.has(facts.shipment_status)) return { code: 'REDELIVERY_NOT_APPLICABLE' };
  if (facts.version !== version)
    return { code: 'VERSION_CONFLICT', current_version: facts.version };
  return null;
}

/** D5: an allowed capability records the carrier command; any refusal opens the manual checklist. */
export function choosePath(decision: CapabilityDecision) {
  return decision.allowed
    ? { path: 'CARRIER_COMMAND' as const, status: 'PENDING_DISPATCH' as const, outcome: null }
    : {
        path: 'MANUAL_CHECKLIST' as const,
        status: 'CHECKLIST_OPEN' as const,
        outcome: decision.outcome,
      };
}

/**
 * D3 write rule: only branch and warehouse grants count (tenant-wide search widens reads, never
 * writes); a case naming no place needs every branch and every warehouse, as the system Owner has.
 */
export function caseWritable(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (origin.branch_id === null && origin.warehouse_id === null)
    return scopes.branches.all && scopes.warehouses.all;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}
