import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, type Grants } from '../carrier-accounts/carrier-account-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus, type RbacService } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';

/** The caller as one snapshot: tenant, author and the carrier accounts it may touch. */
export interface ThresholdScope {
  merchantId: string;
  userId: string;
  /** Row filter for `carrier_accounts`, already bound to the session tenant (D5). */
  accounts: Prisma.CarrierAccountWhereInput;
}

export function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền với ngưỡng chuyển tiền');
}

/**
 * Every SessionService validity rule (ACTIVE, absolute lifetime and inactivity limit, through its
 * exported `isSessionExpired`), re-read in the caller's snapshot: the session can end between the
 * guard and the transaction. A missing session id is not trusted either.
 */
async function assertLiveSession(tx: Prisma.TransactionClient, actor: ActorContext) {
  const session = actor.sessionId
    ? await tx.deviceSession.findFirst({
        where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
        select: { status: true, is_revoked: true, expires_at: true, last_active_at: true },
      })
    : null;
  if (
    !session ||
    session.status !== 'ACTIVE' ||
    session.is_revoked ||
    isSessionExpired(session, new Date())
  ) {
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên làm việc đã hết hạn hoặc bị thu hồi',
      false,
      'LOGIN'
    );
  }
}

/** Grants follow FEAT-CAR-02: owners see every account, others only those inside their scopes. */
async function scopeOf(
  tx: Prisma.TransactionClient,
  merchantId: string,
  userId: string
): Promise<ThresholdScope> {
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
 * D5, write path: actor, role and role permissions are locked by `lockAndAuthorizeActor`, the
 * session is re-checked with the inactivity limit, and the scopes are read from the locked user row.
 */
export async function authorizeThresholdWriter(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string
): Promise<ThresholdScope> {
  const { actorSnapshot, permSet } = await rbac.lockAndAuthorizeActor(tx, actor, []);
  const { merchantId, userId } = actorSnapshot;
  if (!merchantId || !userId || actorSnapshot.role === 'PLATFORM_ADMIN') forbidden();
  await assertLiveSession(tx, actorSnapshot);
  if (!permSet.has(permission)) forbidden();
  return scopeOf(tx, merchantId, userId);
}

/**
 * D5, read path: the same checks with ordinary reads in the caller's RepeatableRead snapshot, so a
 * read never takes row locks on the user or the shared system role rows.
 */
export async function authorizeThresholdReader(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  permission: string | readonly string[]
): Promise<ThresholdScope> {
  const { merchantId, userId } = actor;
  if (!merchantId || !userId) forbidden();
  await assertLiveSession(tx, actor);
  const scope = await scopeOf(tx, merchantId, userId);
  const permissions = await rbac.getActorPermissions({ ...actor, merchantId, userId }, tx);
  const required = typeof permission === 'string' ? [permission] : permission;
  if (!required.some((grant) => permissions.includes(grant))) forbidden();
  return scope;
}
