import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActor } from '../cod-ledger/cod-scope';
import { orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import { orderAccess, type Access } from '../shipment-drafts/shipment-draft-access';
import { returnNotFound } from './custody-input';

type Tx = Prisma.TransactionClient;
/** The return's shipment origin, the dimensions the order scope rule decides on (D5). */
export type ReturnOrigin = { id: string; branch_id: string | null; warehouse_id: string | null };

/** RBAC matrix "Receive return/evidence": the only grant that may hold or hand over a return. */
export const CUSTODY_HOLD = Permission.SHIPMENT_RECEIVE_RETURN;
/** Reading the custody history: return handlers, or "View immutable audit log" holders (D2). */
export const CUSTODY_READ = [CUSTODY_HOLD, Permission.AUDIT_VIEW] as const;

const forbidden = (message: string): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', message);
};

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );

/** D7 read: session, user, role and permissions re-read with ordinary reads (no role locks). */
export async function authorizeRead(tx: Tx, rbac: RbacService, actor: ActorContext) {
  const { actor: fresh, permSet } = await readActor(tx, rbac, actor);
  if (fresh.role === 'PLATFORM_ADMIN' || !CUSTODY_READ.some((p) => permSet.has(p)))
    forbidden('Bạn không có quyền xem chuỗi giám sát hàng hoàn');
  return orderScopes(tx, fresh, permSet);
}

/** D7 write: the actor, role and permissions locked, plus the full session validity rule. */
export async function authorizeWrite(tx: Tx, rbac: RbacService, actor: ActorContext) {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  const session = actor.sessionId
    ? await tx.deviceSession.findFirst({
        where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
        select: { status: true, expires_at: true, last_active_at: true },
      })
    : null;
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date()))
    throw sessionInvalid();
  if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(CUSTODY_HOLD))
    forbidden('Bạn không có quyền bàn giao hàng hoàn');
  return orderScopes(tx, actorSnapshot, permSet);
}

/**
 * Locks the return row of this shop (with its shipment's origin) so events of one chain are appended
 * one at a time (D4). Under READ COMMITTED the reads after the lock see the latest committed head.
 */
export async function lockReturn(tx: Tx, merchant_id: string, id: string): Promise<ReturnOrigin> {
  const rows = await tx.$queryRaw<ReturnOrigin[]>`
    SELECT r.id::text AS id, s.branch_id, s.warehouse_id
    FROM return_records r
    JOIN shipments s ON s.id = r.shipment_id AND s.merchant_id = r.merchant_id
    WHERE r.id = ${id}::uuid AND r.merchant_id = ${merchant_id}::uuid
    FOR UPDATE OF r`;
  return rows[0] ?? returnNotFound();
}

/** Out of read scope is indistinguishable from absent (404); read-only scope cannot write (403). */
export function requireAccess(access: Access, need: 'read' | 'write') {
  if (access === 'none') returnNotFound();
  if (need === 'write' && access !== 'write')
    throw new CanonicalApiException(
      403,
      'SCOPE_FORBIDDEN',
      'Bạn không được bàn giao hàng hoàn của kho hoặc chi nhánh này'
    );
}

/**
 * D3: custody passes only to an active staff member of the same shop who holds "Receive
 * return/evidence" and whose own grants allow writing this return. Every refusal is the same field
 * error, so the answer never tells whether a user id exists.
 */
export async function assertEligibleHolder(
  tx: Tx,
  rbac: RbacService,
  merchant_id: string,
  to_user_id: string,
  origin: ReturnOrigin
): Promise<void> {
  const user = await tx.user.findFirst({
    where: { id: to_user_id, merchant_id },
    select: { status: true, role: true, custom_role_id: true },
  });
  const target: ActorContext | null =
    user && isUserActiveStatus(user.status) && user.role !== 'PLATFORM_ADMIN'
      ? {
          userId: to_user_id,
          merchantId: merchant_id,
          role: user.role,
          customRoleId: user.custom_role_id,
        }
      : null;
  const perms = target ? new Set(await rbac.getActorPermissions(target, tx)) : new Set<string>();
  const access =
    target && perms.has(CUSTODY_HOLD)
      ? await orderAccess(tx, merchant_id, await orderScopes(tx, target, perms), origin)
      : 'none';
  if (access !== 'write')
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Người nhận không thể giữ hàng hoàn này',
      false,
      undefined,
      [{ field: 'to_user_id', code: 'NOT_ELIGIBLE', message: 'Chọn nhân viên kho được cấp quyền' }]
    );
}
