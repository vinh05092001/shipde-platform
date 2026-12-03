import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

export const AUDIT_VIEW_PERMISSION = 'audit:view';

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );

const forbidden = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem nhật ký kiểm toán', false);

/**
 * Re-authorizes the reader with ordinary reads inside the caller's RepeatableRead transaction (D3).
 * A read-only list takes no FOR UPDATE locks: those deadlock with role deletion and serialize every
 * shop on the shared system role rows. Returns the shop whose rows may be listed.
 */
export async function authorizeAuditReader(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext
): Promise<string> {
  if (!actor.sessionId || !actor.userId || !actor.merchantId) throw sessionInvalid();
  const session = await tx.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId },
    select: { status: true, expires_at: true, last_active_at: true },
  });
  // SessionService's own expiry rule (absolute lifetime and inactivity) decides, so a session that
  // lapsed or was revoked after SessionGuard accepted it still answers LOGIN.
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date())) {
    throw sessionInvalid();
  }
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { status: true, merchant_id: true, role: true, store_scopes: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.merchant_id !== actor.merchantId) {
    throw forbidden();
  }
  // No consent grant exists yet for a platform operator (RBAC matrix: time-bound), so none reads.
  if (user.role === 'PLATFORM_ADMIN') throw forbidden();
  const grants = new Set(await rbac.getActorPermissions(actor, tx));
  if (!grants.has(AUDIT_VIEW_PERMISSION)) throw forbidden();
  // The shop-wide log covers every branch and warehouse, so a scoped reader needs the `*` scope (D2).
  if (user.role !== 'OWNER' && !user.store_scopes.includes('*')) throw forbidden();
  return actor.merchantId;
}
