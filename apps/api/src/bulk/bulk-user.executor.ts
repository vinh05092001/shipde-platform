import type { Prisma } from '@prisma/client';
import {
  BulkActionType,
  BulkItemStatus,
  isActiveStatus,
  type BulkActionItemResult,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { assertWithinLimit } from '../auth/shop-limits';
import type { SessionService } from '../session/session.service';
import type { ValidatedBulkActionDto } from './bulk.dto';
import { auditUserStatus } from './bulk-audit';

type UserScopes = { store_scopes: string[]; warehouse_scopes: string[] };
export type BulkActor = {
  userId: string;
  merchantId: string;
  grants: (UserScopes & { role: string }) | null;
};

function failed(id: string, code: string, message: string): BulkActionItemResult {
  return { id, status: BulkItemStatus.FAILED, error: { code, message } };
}

/**
 * One scope dimension of a bulk user target. The system Owner is unscoped and reaches every user of
 * the shop, as the A4 shop rows rule does. A wildcard grant is shop-wide for that dimension, so it
 * also reaches users whose list is empty. Any other caller needs an overlapping grant: a user with
 * an empty list is shop-wide-unassigned and stays outside a scoped manager's reach, and an empty
 * caller grant reaches nobody.
 */
export function scopesOverlap(granted: string[], target: string[], unscopedCaller = false) {
  if (unscopedCaller || granted.includes('*')) return true;
  return target.length > 0 && target.some((scope) => granted.includes(scope));
}

export function authorizeUser<T extends UserScopes>(
  actor: BulkActor,
  id: string,
  target: T | null
): { user: T } | { failure: BulkActionItemResult } {
  if (!target)
    return {
      failure: failed(
        id,
        'ITEM_NOT_FOUND',
        'Người dùng không tồn tại hoặc không thuộc cửa hàng của bạn'
      ),
    };
  const owner = actor.grants?.role === 'OWNER';
  if (!scopesOverlap(actor.grants?.store_scopes ?? [], target.store_scopes, owner)) {
    return {
      failure: failed(
        id,
        'SCOPE_FORBIDDEN',
        'Bạn không có quyền quản lý người dùng ngoài phạm vi chi nhánh được phân công'
      ),
    };
  }
  if (!scopesOverlap(actor.grants?.warehouse_scopes ?? [], target.warehouse_scopes, owner)) {
    return {
      failure: failed(
        id,
        'SCOPE_FORBIDDEN',
        'Bạn không có quyền quản lý người dùng ngoài phạm vi kho hàng được phân công'
      ),
    };
  }
  return { user: target };
}

export async function executeUserItem(
  tx: Prisma.TransactionClient,
  sessions: SessionService,
  actor: BulkActor,
  id: string,
  dto: ValidatedBulkActionDto,
  clientIp: string,
  correlationId: string
): Promise<BulkActionItemResult> {
  const where = { id, merchant_id: actor.merchantId };
  // Lock the target first so a concurrent scope or role change cannot slip past the checks.
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid AND merchant_id = ${actor.merchantId}::uuid FOR UPDATE`;
  const user = await tx.user.findFirst({
    where,
    select: {
      id: true,
      email: true,
      phone: true,
      role: true,
      status: true,
      store_scopes: true,
      warehouse_scopes: true,
    },
  });
  const authorized = authorizeUser(actor, id, user);
  if ('failure' in authorized) return authorized.failure;
  const target = authorized.user;

  if (target.role === 'OWNER' && actor.grants?.role !== 'OWNER') {
    return failed(
      id,
      'FORBIDDEN',
      'Vượt quá hạn mức phân quyền: Bạn không có quyền thay đổi tài khoản của Chủ cửa hàng'
    );
  }

  const activating = dto.action === BulkActionType.ACTIVATE;
  if (activating) {
    if (isActiveStatus(target.status)) {
      return {
        id,
        status: BulkItemStatus.SUCCEEDED,
        data: { id, status: 'active', note: 'ALREADY_ACTIVE' },
      };
    }
    if (target.status.toLowerCase() !== 'suspended') {
      return failed(
        id,
        'INVALID_STATUS_TRANSITION',
        'Chỉ có thể kích hoạt lại tài khoản đang ở trạng thái SUSPENDED'
      );
    }
    // FEAT-ADM-06 D5: reactivation takes a user seat; a full shop fails only this item.
    try {
      await assertWithinLimit(tx, actor.merchantId, 'max_active_users');
    } catch (err) {
      if (err instanceof CanonicalApiException && err.code === 'SHOP_LIMIT_REACHED')
        return failed(
          id,
          err.code,
          (err.getResponse() as { error: { message: string } }).error.message
        );
      throw err;
    }
  } else {
    if (id === actor.userId)
      return failed(
        id,
        'SELF_SUSPENSION_PROHIBITED',
        'Bạn không thể tự vô hiệu hóa tài khoản của chính mình'
      );
    if (!isActiveStatus(target.status)) {
      return failed(
        id,
        'INVALID_STATUS_TRANSITION',
        'Chỉ có thể tạm dừng tài khoản đang ở trạng thái ACTIVE'
      );
    }
    if (target.role === 'OWNER') {
      const otherOwners = await tx.user.count({
        where: {
          merchant_id: actor.merchantId,
          role: 'OWNER',
          status: { in: ['active', 'ACTIVE'] },
          id: { not: id },
        },
      });
      if (otherOwners === 0)
        return failed(
          id,
          'CANNOT_REMOVE_LAST_OWNER',
          'Không thể vô hiệu hóa chủ sở hữu duy nhất còn hoạt động của cửa hàng'
        );
    }
  }

  const status = activating ? 'active' : 'suspended';
  await tx.user.update({ where, data: { status } });
  if (!activating) {
    await sessions.revokeTargetUserSessions(
      id,
      actor.merchantId,
      actor.userId,
      'BULK_DEACTIVATION',
      correlationId || '',
      clientIp,
      tx
    );
  }
  await auditUserStatus(tx, actor, target, status, clientIp);
  return { id, status: BulkItemStatus.SUCCEEDED, data: { id, status } };
}
