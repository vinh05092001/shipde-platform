import { RoleEnum } from '@prisma/client';

interface LockedLoginPolicy {
  password_hash: string;
  status: string;
  require_mfa_all_staff: boolean;
  mfa_enrollment_required_at: Date | null;
}

/** Lock the matching shop before locking the user in the same transaction as session creation. */
export async function lockMfaEnrollmentPolicy(
  tx: { $queryRaw<T>(query: TemplateStringsArray, ...values: unknown[]): Promise<T> },
  user: { id: string; role: RoleEnum; merchant_id: string | null }
): Promise<LockedLoginPolicy | undefined> {
  // The materialized shop read supplies the join row before FOR UPDATE OF u can lock the user.
  // FOR SHARE conflicts with admin policy writes but allows concurrent sign-ins for the shop.
  const [policy] = await tx.$queryRaw<LockedLoginPolicy[]>`
    WITH locked_shop AS MATERIALIZED (
      SELECT id, require_mfa_all_staff
      FROM merchants
      WHERE id = ${user.merchant_id}::uuid
      FOR SHARE
    )
    SELECT u.password_hash, u.status, u.mfa_enrollment_required_at,
      COALESCE(locked_shop.require_mfa_all_staff, false) AS require_mfa_all_staff
    FROM users AS u
    LEFT JOIN locked_shop ON locked_shop.id = u.merchant_id
    WHERE u.id = ${user.id}::uuid
      AND u.merchant_id IS NOT DISTINCT FROM ${user.merchant_id}::uuid
      AND u.role::text = ${user.role}
      AND (u.merchant_id IS NULL OR locked_shop.id IS NOT NULL)
    FOR UPDATE OF u`;
  return policy;
}

export function enrollmentRequiredMessage(role: RoleEnum | string): string {
  return role === RoleEnum.OWNER
    ? 'Tài khoản Chủ shop (Owner) bắt buộc phải hoàn thành thiết lập xác thực hai yếu tố (MFA)'
    : 'Cửa hàng yêu cầu mọi nhân viên hoàn thành thiết lập xác thực hai yếu tố (MFA)';
}
