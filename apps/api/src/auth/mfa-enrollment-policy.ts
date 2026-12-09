import { RoleEnum } from '@prisma/client';

type PolicyReader = {
  user: {
    findFirst(args: {
      where: { id: string; merchant_id: string };
      select: {
        mfa_enrollment_required_at: true;
        merchant: { select: { require_mfa_all_staff: true } };
      };
    }): Promise<{
      mfa_enrollment_required_at: Date | null;
      merchant: { require_mfa_all_staff: boolean } | null;
    } | null>;
  };
};

/**
 * Whether a shop user who has no ACTIVE factor must enroll before a session is issued.
 * FEAT-AUTH-05: owners always. FEAT-ADM-07 D7: every user of a shop with require_mfa_all_staff,
 * and a user whose MFA a platform administrator reset. Users with an active factor get the
 * challenge instead, so this is asked only on the no-factor path. A failed read fails closed.
 */
export async function mustEnrollMfa(
  db: PolicyReader,
  user: { id: string; role: RoleEnum | string; merchant_id: string | null }
): Promise<boolean> {
  if (user.role === RoleEnum.OWNER) return true;
  if (!user.merchant_id) return false;
  const row = await db.user.findFirst({
    where: { id: user.id, merchant_id: user.merchant_id },
    select: {
      mfa_enrollment_required_at: true,
      merchant: { select: { require_mfa_all_staff: true } },
    },
  });
  if (!row) return true;
  return (
    row.mfa_enrollment_required_at instanceof Date || row.merchant?.require_mfa_all_staff === true
  );
}

export function enrollmentRequiredMessage(role: RoleEnum | string): string {
  return role === RoleEnum.OWNER
    ? 'Tài khoản Chủ shop (Owner) bắt buộc phải hoàn thành thiết lập xác thực hai yếu tố (MFA)'
    : 'Cửa hàng yêu cầu mọi nhân viên hoàn thành thiết lập xác thực hai yếu tố (MFA)';
}
