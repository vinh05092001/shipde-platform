import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { INACTIVITY_DAYS } from '../session/session.service';

const DAY_MS = 24 * 60 * 60 * 1000;

const TRACKING_DENIED = 'Bạn không có quyền xem hành trình vận đơn';

function forbidden(message = TRACKING_DENIED): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', message);
}

/**
 * Every SessionGuard rule (ACTIVE, not revoked, absolute expiry and the inactivity limit), re-read
 * inside the caller's snapshot: the session can end between the guard and the transaction. FEAT-AUD-08
 * adds it after `lockAndAuthorizeActor`, which does not check revocation or the inactivity limit.
 */
export async function assertLiveSession(tx: Prisma.TransactionClient, actor: ActorContext) {
  const now = new Date();
  const live =
    actor.sessionId &&
    (await tx.deviceSession.findFirst({
      where: {
        id: actor.sessionId,
        user_id: actor.userId,
        merchant_id: actor.merchantId,
        status: 'ACTIVE',
        is_revoked: false,
        revoked_at: null,
        expires_at: { gt: now },
        last_active_at: { gt: new Date(now.getTime() - INACTIVITY_DAYS * DAY_MS) },
      },
      select: { id: true },
    }));
  if (!live)
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
      false,
      'LOGIN'
    );
}

/**
 * D5: read-only route, so session, user, role and permissions are ordinary reads in the caller's
 * RepeatableRead snapshot (no FOR UPDATE: a read never queues behind role administration). Returns
 * the actor with its live role and the live permission set. FEAT-AUD-01 reuses it with its own
 * denial message.
 */
export async function readTrackingActor(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string,
  deniedMessage = TRACKING_DENIED
) {
  await assertLiveSession(tx, actor);
  // Pinned to the session tenant: a user id never resolves to a row of another shop.
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { role: true, custom_role_id: true, merchant_id: true, status: true },
  });
  if (
    !user ||
    !isUserActiveStatus(user.status) ||
    user.role === 'PLATFORM_ADMIN' ||
    !actor.merchantId ||
    user.merchant_id !== actor.merchantId
  )
    return forbidden(deniedMessage);
  const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  const permissions = new Set(await rbac.getActorPermissions(live, tx));
  if (!permissions.has(permission)) return forbidden(deniedMessage);
  return { actor: live, permissions };
}
