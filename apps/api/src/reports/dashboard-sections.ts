import type { Prisma } from '@prisma/client';
import type { RoleDashboard } from '@shipde/contracts';
import { CLOSED } from '../exceptions/exceptions-input';
import { DUE_SOON_HOURS, caseScopeWhere } from '../exceptions/exceptions-scope';
import type { OrderScopes } from '../orders/order-scope';
import { shipmentScopeWhere } from '../returns/returns-scope';
import { expectedWhere } from '../returns/returns-view';

/** D7: the FEAT-EXC-02 workbox read ("Track/view exceptions"); no new permission. */
export const EXCEPTIONS_PERMISSION = 'shipment:track_exceptions';
/** D7: the FEAT-RET-01 expected-returns read ("Receive return/evidence"); no new permission. */
export const RETURNS_PERMISSION = 'shipment:receive_return';

const HOUR_MS = 60 * 60 * 1000;

type Window = { gte: Date; lte: Date };
type SectionReader = Pick<
  Prisma.TransactionClient,
  'exceptionCase' | 'shipment' | 'returnRecord' | 'warehouse' | 'branch'
>;
/** What every section needs: the snapshot, the shop, the caller's scopes, the clock and today. */
export type SectionInput = {
  tx: SectionReader;
  merchant_id: string;
  scopes: OrderScopes;
  now: Date;
  today: Window;
};

/**
 * D8: the shop's exception cases inside the FEAT-EXC-02 case scope. The case and its joined
 * shipment are both pinned to the session shop, as the workbox pins them. Open means the workbox
 * default list (not RESCUED, RETURNED or UNRESOLVED); overdue and due soon are the workbox
 * `dueState` boundaries at the snapshot clock; opened today counts cases of any status.
 */
export async function exceptionsSection(
  input: SectionInput
): Promise<NonNullable<RoleDashboard['exceptions']>> {
  const { tx, merchant_id, scopes, now, today } = input;
  const scope = await caseScopeWhere(tx, merchant_id, scopes);
  const count = (extra: Prisma.ExceptionCaseWhereInput) =>
    tx.exceptionCase.count({
      where: { AND: [{ merchant_id, shipment: { merchant_id } }, scope, extra] },
    });
  const isOpen = { status: { notIn: [...CLOSED] } };
  const soon = new Date(now.getTime() + DUE_SOON_HOURS * HOUR_MS);
  return {
    open: await count(isOpen),
    overdue: await count({ ...isOpen, deadline_at: { lte: now } }),
    due_soon: await count({ ...isOpen, deadline_at: { gt: now, lte: soon } }),
    opened_today: await count({ created_at: { gte: today.gte, lte: today.lte } }),
  };
}

/**
 * D9: `expected` is exactly the FEAT-RET-01 queue total. `received_today` counts this shop's
 * return records received in today's window whose shipment is this shop's and inside the same
 * shipment scope the queue applies.
 */
export async function returnsSection(
  input: SectionInput
): Promise<NonNullable<RoleDashboard['returns']>> {
  const { tx, merchant_id, scopes, today } = input;
  const scope = await shipmentScopeWhere(tx, merchant_id, scopes);
  const expected = await tx.shipment.count({ where: expectedWhere(merchant_id, scope) });
  const received_today = await tx.returnRecord.count({
    where: {
      merchant_id,
      received_at: { gte: today.gte, lte: today.lte },
      shipment: { AND: [{ merchant_id }, scope] },
    },
  });
  return { expected, received_today };
}

/** D7: a section is read only when the live permission set holds its permission; else null. */
export async function optionalSection<T>(
  permissions: ReadonlySet<string>,
  permission: string,
  read: () => Promise<T>
): Promise<T | null> {
  return permissions.has(permission) ? read() : null;
}
