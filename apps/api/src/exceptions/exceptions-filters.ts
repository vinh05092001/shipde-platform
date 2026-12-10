import type { Prisma } from '@prisma/client';
import type { WorkboxFilters } from './exceptions-input';
import { DUE_SOON_HOURS } from './exceptions-scope';

const HOUR = 3600 * 1000;
type Where = Prisma.ExceptionCaseWhereInput;

/** D12 with the D6 bounds: the due state as a deadline range at the snapshot clock `now`. */
export function dueWhere(state: WorkboxFilters['due_state'], now: Date): Where | null {
  const soon = new Date(now.getTime() + DUE_SOON_HOURS * HOUR);
  if (state === 'OVERDUE') return { deadline_at: { lte: now } };
  if (state === 'DUE_SOON') return { deadline_at: { gt: now, lte: soon } };
  if (state === 'ON_TRACK') return { deadline_at: { gt: soon } };
  return null;
}

/**
 * D12: the A2 filters other than attempts, each a condition AND-ed with the tenant, scope and state
 * rule, so a filter can only narrow. `warehouseRefs` are the stored references (id or code) that
 * resolve to the requested warehouse row under D4. Age is whole hours since `created_at` at `now`.
 */
export function filterWhere(f: WorkboxFilters, now: Date, warehouseRefs: string[] | null): Where[] {
  const where: Where[] = [];
  // D21: a literal substring of the stored code (validated without wildcards); Prisma binds it.
  if (f.q) where.push({ tracking_code: { contains: f.q, mode: 'insensitive' } });
  if (f.carrier_code) where.push({ shipment: { carrier_code: f.carrier_code } });
  if (warehouseRefs !== null) where.push({ warehouse_id: { in: warehouseRefs } });
  if (f.assigned_to !== undefined)
    where.push({ assigned_to: f.assigned_to === 'UNASSIGNED' ? null : f.assigned_to });
  const due = dueWhere(f.due_state, now);
  if (due) where.push(due);
  if (f.min_age_hours !== undefined)
    where.push({ created_at: { lte: new Date(now.getTime() - f.min_age_hours * HOUR) } });
  if (f.max_age_hours !== undefined)
    where.push({ created_at: { gte: new Date(now.getTime() - f.max_age_hours * HOUR) } });
  if (f.cod_min !== undefined) where.push({ shipment: { cod_amount: { gte: BigInt(f.cod_min) } } });
  if (f.cod_max !== undefined) where.push({ shipment: { cod_amount: { lte: BigInt(f.cod_max) } } });
  return where;
}
