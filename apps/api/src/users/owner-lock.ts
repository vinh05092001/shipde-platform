import { HttpStatus } from '@nestjs/common';
import { Prisma, RoleEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  type RbacService,
  isMfaAssuranceFresh,
  SENSITIVE_CAPABILITY_PERMISSIONS,
} from '../rbac/rbac.service';

export type OwnerChangeActor = {
  userId: string;
  merchantId: string;
  role?: string;
  sessionId?: string;
};
export type LockedTarget = {
  id: string;
  role: RoleEnum;
  status: string;
  custom_role_id: string | null;
  full_name: string;
  store_scopes: string[];
  warehouse_scopes: string[];
  carrier_account_scopes: string[];
};
type LockedAuthority = Awaited<ReturnType<RbacService['lockAndAuthorizeActor']>>;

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
  targetUserId: string,
  missingTarget: () => Error = () =>
    new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Người dùng không tồn tại hoặc không thuộc cửa hàng này',
      false
    )
) {
  await tx.$queryRaw`SELECT id FROM merchants WHERE id = ${actor.merchantId}::uuid FOR NO KEY UPDATE`;
  if (!rbac) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Không thể xác minh quyền của người thực hiện'
    );
  }
  const authority = await rbac.lockAndAuthorizeActor(tx, actor, ['iam:manage_users']);
  const rows = await tx.$queryRaw<LockedTarget[]>`
    SELECT id, role::text AS role, status, custom_role_id, full_name,
           store_scopes, warehouse_scopes, carrier_account_scopes FROM users
    WHERE id = ${targetUserId}::uuid AND merchant_id = ${actor.merchantId}::uuid
    FOR UPDATE`;
  const target = rows?.[0];
  if (!target) throw missingTarget();
  if (String(target.role) === 'OWNER' && String(authority.actorSnapshot.role) !== 'OWNER') {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Vượt quá hạn mức phân quyền: Bạn không có quyền thay đổi tài khoản của Chủ cửa hàng',
      false
    );
  }
  return { target, authority };
}

export type LockedGrantor = {
  role: string;
  store_scopes: string[] | null;
  warehouse_scopes: string[] | null;
  carrier_account_scopes: string[] | null;
};

/**
 * Role and scope grants (BR-USR-05, BR-SCOPE-03). After lockOwnerChange has locked the actor row,
 * re-reads the actor's current role and scopes, so a ceiling is never checked against values the
 * actor lost while the request waited for the lock.
 */
export async function lockGrantChange(
  tx: Prisma.TransactionClient,
  rbac: RbacService | undefined,
  actor: OwnerChangeActor,
  targetUserId: string,
  missingTarget?: () => Error
) {
  const locked = await lockOwnerChange(tx, rbac, actor, targetUserId, missingTarget);
  const rows = await tx.$queryRaw<LockedGrantor[]>`
    SELECT role::text AS role, store_scopes, warehouse_scopes, carrier_account_scopes FROM users
    WHERE id = ${actor.userId}::uuid AND merchant_id = ${actor.merchantId}::uuid`;
  const grantor = rows?.[0];
  if (!grantor) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Không thể xác minh quyền của người thực hiện'
    );
  }
  return { ...locked, grantor };
}

/** Role edits, deletes and seed reconciliation lock the parent before changing its mappings. */
export async function authorizeRoleGrant(
  tx: Prisma.TransactionClient,
  authority: LockedAuthority,
  role: RoleEnum,
  customRoleId: string | null
) {
  const { actorSnapshot, permSet } = authority;
  const rows =
    customRoleId === null
      ? await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM roles WHERE code = ${role} AND is_system AND merchant_id IS NULL FOR SHARE`
      : await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM roles WHERE id = ${customRoleId}::uuid
        AND merchant_id = ${actorSnapshot.merchantId}::uuid AND NOT is_system FOR SHARE`;
  if (!rows[0]) {
    throw new CanonicalApiException(HttpStatus.FORBIDDEN, 'FORBIDDEN', 'Không thể cấp vai trò này');
  }
  const grants = await tx.rolePermission.findMany({
    where: { role_id: rows[0].id },
    select: { permission: { select: { code: true } } },
  });
  if (grants.some(({ permission }) => !permSet.has(permission.code))) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'PRIVILEGE_ESCALATION_DENIED',
      'Không thể cấp quyền vượt quá thẩm quyền của bạn'
    );
  }
  if (
    grants.some(({ permission }) => SENSITIVE_CAPABILITY_PERMISSIONS.has(permission.code)) &&
    (!actorSnapshot.sessionId ||
      !isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt))
  ) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'MFA_FRESH_AUTH_REQUIRED',
      'Thao tác gán quyền hạn nhạy cảm yêu cầu phiên làm việc đã xác thực MFA'
    );
  }
}

/** BR-USR-05: only an OWNER grants OWNER, and a non-owner grants only its own role. */
export function assertRoleCeiling(role: string, grantorRole: string | undefined) {
  if (String(grantorRole) === 'OWNER') return;
  if (role === 'OWNER') {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Vượt quá hạn mức phân quyền: Bạn không có quyền chỉ định vai trò Chủ cửa hàng (OWNER)',
      false
    );
  }
  if (role !== String(grantorRole)) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      `Vượt quá hạn mức phân quyền: Bạn không thể phân quyền vai trò ${role} vượt quá quyền hạn của mình`,
      false
    );
  }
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
