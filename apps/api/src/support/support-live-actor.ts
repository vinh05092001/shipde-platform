import { HttpStatus } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { INACTIVITY_DAYS } from '../session/session.service';

const DAY_MS = 24 * 60 * 60 * 1000;

export function sessionInvalid() {
  return new CanonicalApiException(
    HttpStatus.UNAUTHORIZED,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
    false,
    'LOGIN'
  );
}

export function replyForbidden(): never {
  throw new CanonicalApiException(
    HttpStatus.FORBIDDEN,
    'FORBIDDEN_PERMISSION_REQUIRED',
    'Bạn không có quyền trao đổi trong yêu cầu hỗ trợ'
  );
}

/**
 * Every SessionGuard rule, re-read inside the caller's transaction: the session can end between
 * the guard and the transaction. Ordinary read; it takes no lock.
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
  if (!live) throw sessionInvalid();
}

/**
 * Read-only routes: session, user, role and permissions in the caller's RepeatableRead snapshot
 * without FOR UPDATE, so reads never queue behind (or deadlock with) role administration.
 */
export async function readShopActor(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string
): Promise<ActorContext> {
  await assertLiveSession(tx, actor);
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { role: true, custom_role_id: true, merchant_id: true, status: true },
  });
  if (
    !user ||
    !isUserActiveStatus(user.status) ||
    user.role === 'PLATFORM_ADMIN' ||
    !actor.merchantId ||
    user.merchant_id !== actor.merchantId
  )
    return replyForbidden();
  const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  if (!(await rbac.getActorPermissions(live, tx)).includes(permission)) return replyForbidden();
  return live;
}
