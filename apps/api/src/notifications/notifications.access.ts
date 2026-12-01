import { HttpStatus } from '@nestjs/common';
import { RoleEnum } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from '../auth/auth.service';

/**
 * D4: Recipient endpoints re-evaluate live server-side user/role/merchant state on every request
 * (never relying solely on stale JWT role claims) and explicitly reject PLATFORM_ADMIN.
 */
export async function assertRecipientSession(
  prisma: PrismaService,
  actor: {
    userId: string;
    merchantId: string | null;
    role: string;
  }
): Promise<{ userId: string; merchantId: string; role: RoleEnum }> {
  if (!actor.userId) {
    throw new CanonicalApiException(
      HttpStatus.UNAUTHORIZED,
      'SESSION_INVALID',
      'Phiên đăng nhập không hợp lệ'
    );
  }
  const dbUser = await prisma.user.findUnique({
    where: { id: actor.userId },
    select: { id: true, role: true, merchant_id: true, status: true },
  });
  if (!dbUser) {
    throw new CanonicalApiException(
      HttpStatus.UNAUTHORIZED,
      'SESSION_INVALID',
      'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
    );
  }
  const statusLower = String(dbUser.status || '').toLowerCase();
  if (statusLower === 'disabled' || statusLower === 'suspended') {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Tài khoản đã bị vô hiệu hóa'
    );
  }
  if (
    dbUser.role === RoleEnum.PLATFORM_ADMIN ||
    !dbUser.merchant_id ||
    !actor.merchantId ||
    dbUser.merchant_id !== actor.merchantId
  ) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Tài khoản này không có quyền truy cập hộp thư thông báo cửa hàng'
    );
  }
  return { userId: dbUser.id, merchantId: dbUser.merchant_id, role: dbUser.role };
}

/**
 * D5: Recovery endpoints re-evaluate live tenant-scoped server role on every request;
 * strictly fail-closed to RoleEnum.OWNER (no string-claim SHIPDE_OPERATOR bypass while absent from RoleEnum).
 */
export async function assertRecoveryOperator(
  prisma: PrismaService,
  actor: {
    userId: string;
    merchantId: string | null;
    role: string;
  }
): Promise<{ userId: string; merchantId: string }> {
  const resolved = await assertRecipientSession(prisma, actor);
  if (resolved.role !== RoleEnum.OWNER) {
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Chỉ chủ cửa hàng thuộc phạm vi hiện hành mới có quyền khôi phục gửi email thông báo'
    );
  }
  return { userId: resolved.userId, merchantId: resolved.merchantId };
}
