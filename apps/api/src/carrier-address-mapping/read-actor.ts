import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );

/**
 * Re-reads the session, user, role and permissions with ordinary reads in the caller's
 * RepeatableRead transaction (D6). A read-only endpoint takes no FOR UPDATE locks: those would
 * deadlock with role deletion and serialize every shop on the shared system role rows.
 */
export async function readActorPermissions(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext
): Promise<Set<string>> {
  if (!actor.sessionId || !actor.userId) throw sessionInvalid();
  const session = await tx.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId },
    select: { status: true, expires_at: true, last_active_at: true },
  });
  // A session that expired (absolute or inactivity) or was revoked after SessionGuard accepted
  // it must still say LOGIN; SessionService's own expiry rule decides.
  if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date())) {
    throw sessionInvalid();
  }
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { status: true, merchant_id: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.merchant_id !== actor.merchantId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Người dùng không thuộc cửa hàng hiện tại');
  }
  return new Set(await rbac.getActorPermissions(actor, tx));
}
