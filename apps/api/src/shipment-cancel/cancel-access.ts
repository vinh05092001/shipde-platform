import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { orderAccess } from '../shipment-drafts/shipment-draft-access';
import { CANCEL_PERMISSION } from './cancel-input';
import { lockShipment, notFound } from './cancel-store';

type Tx = Prisma.TransactionClient;

/** Locks the actor row and reads its permissions; 403 before any shipment read (D2). */
async function lockActor(rbac: RbacService, tx: Tx, actor: ActorContext) {
  const authorized = await rbac.lockAndAuthorizeActor(tx, actor, []);
  if (
    authorized.actorSnapshot.role === 'PLATFORM_ADMIN' ||
    !authorized.permSet.has(CANCEL_PERMISSION)
  )
    throw new CanonicalApiException(
      403,
      'FORBIDDEN_PERMISSION_REQUIRED',
      'Bạn không có quyền hủy vận đơn'
    );
  return authorized;
}

/**
 * D2/D4 step 1, authorisation: the repo-wide scope rule (`orderScopes` + `orderAccess`) decided in
 * its own repeatable-read transaction (`inScopeSnapshot`), exactly as every other order and shipment
 * endpoint does. Grants and the shipment's stored origin name shop rows by code, so they are resolved
 * in one snapshot; a concurrent shop-row change aborts and reruns it. The transaction has ended
 * before planning starts (never nested). Foreign, missing, malformed and out-of-read-scope ids are
 * one 404; readable but not writable (order write rule, or no sender warehouse) is 403
 * SCOPE_FORBIDDEN. Returns the shipment id the planning step locks.
 */
export function authorizeCancel(
  db: PrismaService,
  rbac: RbacService,
  actor: ActorContext,
  id: string
): Promise<string> {
  return inScopeSnapshot(db, async (tx) => {
    const { actorSnapshot, permSet } = await lockActor(rbac, tx, actor);
    const merchant_id = actor.merchantId;
    if (!isUuid(id)) return notFound();
    const shipment = await tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      select: { id: true, branch_id: true, warehouse_id: true },
    });
    if (!shipment) return notFound();
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const access = await orderAccess(tx, merchant_id, scopes, shipment);
    if (access === 'none') return notFound();
    if (access !== 'write')
      throw new CanonicalApiException(
        403,
        'SCOPE_FORBIDDEN',
        'Bạn không được hủy vận đơn của kho hoặc chi nhánh này'
      );
    return shipment.id;
  });
}

/**
 * D4 step 2, the planning transaction's first statements (READ COMMITTED, after step 1 committed):
 * the actor row lock with its permission re-read, then the shipment row lock, which re-checks by id
 * that the shipment still belongs to the session merchant (else 404). No shop rows are locked and no
 * scope is re-resolved by code here: a grant revoked between step 1 and step 2 is the same
 * check-then-act window every endpoint that authorises before it writes has (D2).
 */
export async function lockForCancel(rbac: RbacService, tx: Tx, actor: ActorContext, id: string) {
  await lockActor(rbac, tx, actor);
  return lockShipment(tx, actor.merchantId, id);
}
