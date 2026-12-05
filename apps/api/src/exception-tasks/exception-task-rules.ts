import type { ExceptionCaseStatusEnum } from '@prisma/client';
import { orderInScope, type OrderOrigin, type OrderScopes } from '../orders/order-scope';
import type { AssignmentInput } from './exception-task-input';

/** Finished case states (as in the FEAT-EXC-02 workbox): no one works them, so no one is assigned. */
export const FINISHED: ReadonlySet<ExceptionCaseStatusEnum> = new Set([
  'RESCUED',
  'RETURNED',
  'UNRESOLVED',
]);

export type CaseState = {
  status: ExceptionCaseStatusEnum;
  assigned_to: string | null;
  version: number;
};

export type Decision =
  | { kind: 'closed' }
  | { kind: 'unchanged' }
  | { kind: 'stale'; current_version: number }
  | { kind: 'apply'; status: ExceptionCaseStatusEnum };

/**
 * D2/D4: an assignment takes an OPEN case to ASSIGNED (the product state ACKNOWLEDGED: someone owns
 * it) and leaves any other working state as it is. A finished case is closed. A request that names
 * the owner the case already has is answered with the case unchanged, so a retried command is safe;
 * anything else must name the version the caller saw.
 */
export function decide(row: CaseState, input: AssignmentInput): Decision {
  if (FINISHED.has(row.status)) return { kind: 'closed' };
  if (row.status !== 'OPEN' && row.assigned_to === input.assignee_user_id)
    return { kind: 'unchanged' };
  if (row.version !== input.version) return { kind: 'stale', current_version: row.version };
  return { kind: 'apply', status: row.status === 'OPEN' ? 'ASSIGNED' : row.status };
}

/**
 * D5 write rule on the place a case names: only branch and warehouse grants count (tenant-wide search
 * widens reads, never writes). A case naming no place is assignable only by an actor granted every
 * branch and every warehouse, as the system Owner is.
 */
export function caseWritable(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (origin.branch_id === null && origin.warehouse_id === null)
    return scopes.branches.all && scopes.warehouses.all;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}
