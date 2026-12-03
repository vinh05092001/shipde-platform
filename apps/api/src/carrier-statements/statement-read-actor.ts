import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isDatabaseConnectivityError } from '../rbac/db-connectivity';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import type { StatementActor } from './carrier-statements.service';

const sessionInvalid = () =>
  new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );

const notMember = () =>
  new CanonicalApiException(403, 'FORBIDDEN', 'Người dùng không thuộc cửa hàng hiện tại');

/** A lost database is a retryable 503, as in RbacService; anything else surfaces unchanged. */
function readFailure(err: unknown): unknown {
  if (err instanceof CanonicalApiException || !isDatabaseConnectivityError(err)) return err;
  return new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Không thể tải quyền người dùng lúc này',
    true
  );
}

/**
 * D18 round 5: the statement reads' own actor re-read. Same rules as the shared
 * `readActorPermissions` (session status and expiry, active user, custom role before system
 * role), but every tenant-owned row is read with the authenticated `merchant_id` in the same
 * predicate as its id: the session (`id` + `user_id` + `merchant_id`), the user (`id` +
 * `merchant_id`) and a custom role (`id` + `merchant_id`). System roles are global rows
 * (`is_system`, no shop). An actor outside the shop finds no user row and gets 403.
 */
export async function readStatementActorPermissions(
  tx: Prisma.TransactionClient,
  actor: StatementActor
): Promise<Set<string>> {
  if (!actor.sessionId || !actor.userId || !actor.merchantId) throw sessionInvalid();
  try {
    const session = await tx.deviceSession.findFirst({
      where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
      select: { status: true, expires_at: true, last_active_at: true },
    });
    if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date())) {
      throw sessionInvalid();
    }
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id: actor.merchantId },
      select: { status: true, role: true, custom_role_id: true },
    });
    if (!user || !isUserActiveStatus(user.status)) throw notMember();
    const role = user.custom_role_id
      ? await tx.role.findFirst({
          where: { id: user.custom_role_id, merchant_id: actor.merchantId },
          select: { permissions: { select: { permission: { select: { code: true } } } } },
        })
      : await tx.role.findFirst({
          where: { code: user.role, is_system: true },
          select: { permissions: { select: { permission: { select: { code: true } } } } },
        });
    return new Set(role?.permissions.map((rp) => rp.permission.code) ?? []);
  } catch (err) {
    throw readFailure(err);
  }
}
