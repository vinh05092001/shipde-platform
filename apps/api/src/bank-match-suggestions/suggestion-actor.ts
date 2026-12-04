import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

type Tx = Prisma.TransactionClient;

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền đối soát khoản nhận');
}

/**
 * D8: read-only route, so session, user, role, permissions and grants are ordinary reads in the
 * caller's RepeatableRead snapshot (no FOR UPDATE: a read never queues behind role administration).
 * Every SessionGuard rule is re-checked because the session can end between the guard and here.
 * Returns the carrier accounts the caller may see (the carrier statement import's grants).
 */
export async function readSuggestionActor(
  tx: Tx,
  rbac: RbacService,
  actor: ActorContext & { merchantId: string; userId: string },
  permission: string
): Promise<string[]> {
  const session = actor.sessionId
    ? await tx.deviceSession.findFirst({
        where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
        select: {
          status: true,
          is_revoked: true,
          revoked_at: true,
          expires_at: true,
          last_active_at: true,
        },
      })
    : null;
  if (
    !session ||
    session.status !== 'ACTIVE' ||
    session.is_revoked ||
    session.revoked_at ||
    isSessionExpired(session, new Date())
  ) {
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
      false,
      'LOGIN'
    );
  }
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: {
      merchant_id: true,
      status: true,
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (
    !user ||
    !isUserActiveStatus(user.status) ||
    user.role === 'PLATFORM_ADMIN' ||
    user.merchant_id !== actor.merchantId
  ) {
    forbidden();
  }
  const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  const permissions = new Set(await rbac.getActorPermissions(live, tx));
  if (!permissions.has(permission)) forbidden();
  const { store_scopes, warehouse_scopes, carrier_account_scopes } = user;
  const scope = accountScope({
    owner: user.role === 'OWNER' && !user.custom_role_id,
    store_scopes,
    warehouse_scopes,
    carrier_account_scopes,
  });
  const accounts = await tx.carrierAccount.findMany({
    where: { AND: [{ merchant_id: actor.merchantId }, scope] },
    select: { id: true },
  });
  return accounts.map((a) => a.id);
}
