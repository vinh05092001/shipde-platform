import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { isSessionExpired } from '../session/session.service';

/** FEAT-BNK-03: session, shop and account-scope checks shared by every allocation route. */

export type AllocationActor = ActorContext & { merchantId: string; userId: string };
export type Tx = Prisma.TransactionClient;

export function notFound(field: 'bank_line_id' | 'carrier_account_id' | 'allocation_id'): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy', false, undefined, [
    { field, code: 'NOT_FOUND', message: 'Không tìm thấy' },
  ]);
}

/** D4: every way the batch is not found (account or reference) is this one identical 404. */
export function batchNotFound(): never {
  return notFound('carrier_account_id');
}

/** D7: the session can end between the guard and the transaction (inactivity included). */
export async function assertSession(tx: Tx, actor: AllocationActor): Promise<void> {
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
    const message = 'Phiên đăng nhập đã hết hạn hoặc không hợp lệ';
    throw new CanonicalApiException(401, 'SESSION_INVALID', message, false, 'LOGIN');
  }
}

/**
 * D4: the caller's grants as a carrier account row filter (combine it with the session shop);
 * null when the caller has no shop membership (or is a platform admin), which sees no account.
 */
export async function grantedAccounts(
  tx: Tx,
  actor: AllocationActor
): Promise<Prisma.CarrierAccountWhereInput | null> {
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: {
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user || user.role === 'PLATFORM_ADMIN') return null;
  const { role, custom_role_id, ...scopes } = user;
  return accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes });
}

/** True when the account belongs to the session shop and lies inside the caller's grants. */
export async function accountInScope(
  tx: Tx,
  actor: AllocationActor,
  accountId: string
): Promise<boolean> {
  const scope = await grantedAccounts(tx, actor);
  if (!scope) return false;
  const account = await tx.carrierAccount.findFirst({
    where: { AND: [{ id: accountId, merchant_id: actor.merchantId }, scope] },
    select: { id: true },
  });
  return account !== null;
}
