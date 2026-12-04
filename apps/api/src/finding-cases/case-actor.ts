import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

/** RBAC matrix "Run/review audit": findings come from the audit run. No new permission (D4). */
export const CASE_PERMISSION = 'reconciliation:run_review_audit';

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem hồ sơ phát hiện');
}

function sessionInvalid(): never {
  throw new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
    false,
    'LOGIN'
  );
}

/**
 * D4: re-reads, inside the caller's RepeatableRead snapshot, every SessionGuard rule (ACTIVE, not
 * revoked, absolute expiry and SessionService's inactivity rule), the user pinned to the session
 * tenant, and the live permission set. `lock` is for the write: it first takes the shared actor
 * row locks (user, session, role, role_permissions), so a grant revoked while the request waited
 * cannot still open a case. The read takes no lock: it must not queue behind role administration.
 */
export async function authorizeCaseActor(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  lock: boolean,
  /** FEAT-CAS-02: permissions an operation needs besides CASE_PERMISSION, checked live. */
  also: readonly string[] = []
) {
  if (!actor.sessionId || !actor.userId || !actor.merchantId) return sessionInvalid();
  if (lock) await rbac.lockAndAuthorizeActor(tx, actor, []);
  const session = await tx.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
    select: {
      status: true,
      is_revoked: true,
      revoked_at: true,
      expires_at: true,
      last_active_at: true,
    },
  });
  if (
    !session ||
    session.status !== 'ACTIVE' ||
    session.is_revoked ||
    session.revoked_at !== null ||
    isSessionExpired(session, new Date())
  )
    return sessionInvalid();
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true, status: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN')
    return forbidden();
  const live: ActorContext & { merchantId: string; userId: string } = {
    ...actor,
    merchantId: actor.merchantId,
    userId: actor.userId,
    role: user.role,
    customRoleId: user.custom_role_id ?? undefined,
  };
  const permissions = new Set(await rbac.getActorPermissions(live, tx));
  if (![CASE_PERMISSION, ...also].every((p) => permissions.has(p))) return forbidden();
  return { actor: live, permissions };
}
