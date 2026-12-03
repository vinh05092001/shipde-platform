import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, type Grants } from '../carrier-accounts/carrier-account-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

/** The caller as one snapshot: tenant, author and the carrier accounts it may touch. */
export interface PolicyScope {
  merchantId: string;
  userId: string;
  /** Row filter for `carrier_accounts`, already bound to the session tenant (D5). */
  accounts: Prisma.CarrierAccountWhereInput;
}

export function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền với chính sách đối soát');
}

function sessionInvalid(): never {
  throw new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên làm việc đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
}

/** Grants follow FEAT-CAR-02: owners see every account, others only those inside their scopes. */
async function scopeOf(
  tx: Prisma.TransactionClient,
  merchantId: string,
  userId: string
): Promise<PolicyScope> {
  const user = await tx.user.findFirst({
    where: { id: userId, merchant_id: merchantId },
    select: {
      role: true,
      status: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user || user.role === 'PLATFORM_ADMIN' || !isUserActiveStatus(user.status)) forbidden();
  const { role, status: _status, custom_role_id, ...scopes } = user;
  const grants: Grants = { owner: role === 'OWNER' && !custom_role_id, ...scopes };
  return {
    merchantId,
    userId,
    accounts: { AND: [{ merchant_id: merchantId }, accountScope(grants)] },
  };
}

/**
 * D5, write path: the actor, its role and role permissions are locked by `lockAndAuthorizeActor`,
 * and the scopes are read from the same locked user row, so a concurrent role or membership change
 * cannot be combined half-old, half-new with the write.
 */
export async function authorizePolicyWriter(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string
): Promise<PolicyScope> {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  const { merchantId, userId } = actorSnapshot;
  if (!merchantId || !userId || actorSnapshot.role === 'PLATFORM_ADMIN') forbidden();
  if (!permSet.has(permission)) forbidden();
  return scopeOf(tx, merchantId, userId);
}

/**
 * D5, read path: the same checks with ordinary reads inside the caller's RepeatableRead snapshot,
 * so a read never takes row locks on the user or the shared role rows. A session that ended after
 * the guard is 401 SESSION_INVALID with `next_action: LOGIN`.
 */
export async function authorizePolicyReader(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string
): Promise<PolicyScope> {
  const { merchantId, userId, sessionId } = actor;
  if (!merchantId || !userId) forbidden();
  if (sessionId) {
    // The same validity rules as SessionService: ACTIVE, within the absolute lifetime and the
    // inactivity limit.
    const session = await tx.deviceSession.findFirst({
      where: { id: sessionId, user_id: userId, merchant_id: merchantId },
      select: { status: true, expires_at: true, last_active_at: true },
    });
    if (!session || session.status !== 'ACTIVE' || isSessionExpired(session)) sessionInvalid();
  }
  const scope = await scopeOf(tx, merchantId, userId);
  const permissions = await rbac.getActorPermissions({ ...actor, merchantId, userId }, tx);
  if (!permissions.includes(permission)) forbidden();
  return scope;
}
