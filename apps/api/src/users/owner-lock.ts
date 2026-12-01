import { HttpStatus } from '@nestjs/common';
import { Prisma, RoleEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';

export type OwnerChangeActor = {
  userId: string;
  merchantId: string;
  role?: string;
  sessionId?: string;
};
export type LockedTarget = { id: string; role: string; status: string };

/**
 * BR-USR-01 across entry points. Every change that can remove an active OWNER (single suspend,
 * deactivate, demotion and POST /bulk-actions) serializes on the same merchant row lock. Under
 * it the actor is re-validated (active status, session, effective permission) and the target
 * row is locked and re-read, so later checks never use values read before the lock.
 * Lock order matches bulk: merchant, actor (and its role), then target.
 */
export async function lockOwnerChange(
  tx: Prisma.TransactionClient,
  rbac: RbacService | undefined,
  actor: OwnerChangeActor,
  targetUserId: string
): Promise<LockedTarget> {
  await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${actor.merchantId}::uuid FOR NO KEY UPDATE`;
  if (!rbac) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Không thể xác minh quyền của người thực hiện'
    );
  }
  const { actorSnapshot } = await rbac.lockAndAuthorizeActor(tx, actor as ActorContext, [
    'iam:manage_users',
  ]);
  const rows = await tx.$queryRaw<LockedTarget[]>`
    SELECT id, role::text AS role, status FROM users
    WHERE id = ${targetUserId}::uuid AND merchant_id = ${actor.merchantId}::uuid
    FOR UPDATE`;
  const target = rows?.[0];
  if (!target) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Người dùng không tồn tại hoặc không thuộc cửa hàng này',
      false
    );
  }
  if (String(target.role) === 'OWNER' && String(actorSnapshot.role) !== 'OWNER') {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Vượt quá hạn mức phân quyền: Bạn không có quyền thay đổi tài khoản của Chủ cửa hàng',
      false
    );
  }
  return target;
}

/** Counts the other active owners under the lock taken by lockOwnerChange. */
export async function assertAnotherActiveOwner(
  tx: Prisma.TransactionClient,
  merchantId: string,
  targetUserId: string,
  message: string
) {
  const others = await tx.user.count({
    where: {
      merchant_id: merchantId,
      role: RoleEnum.OWNER,
      status: { in: ['active', 'ACTIVE'] },
      id: { not: targetUserId },
    },
  });
  if (others === 0) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'CANNOT_REMOVE_LAST_OWNER',
      message,
      false,
      'Vui lòng chỉ định một chủ sở hữu (Owner) khác trước khi thực hiện thao tác này'
    );
  }
}
