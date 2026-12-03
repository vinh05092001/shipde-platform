import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalPermissionCode, type components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isMfaAssuranceFresh, RbacService } from '../rbac/rbac.service';
import { profileInput } from './carrier-account-input';
import { auditCorrelationReason } from '../audit/audit-correlation';

export const GRANT_PROFILE = CanonicalPermissionCode.IAM_GRANT_ACTION_PERMISSION;
type Profile = components['schemas']['CarrierPermissionProfile'];

function snapshot(permission_profile: Profile) {
  return redactSensitiveData({ permission_profile }) as Prisma.InputJsonObject;
}

@Injectable()
export class CarrierProfileService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async set(actor: ActorContext, id: string, body: unknown, correlation: string) {
    const { merchantId: merchant_id, userId: user_id } = actor;
    if (!merchant_id || !user_id || !actor.sessionId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của chủ cửa hàng');
    }
    const profile = profileInput(id, body);
    try {
      const result = await this.db.$transaction(async (tx) => {
        const { actorSnapshot } = await this.rbac.lockAndAuthorizeActor(tx, actor, [GRANT_PROFILE]);
        if (actorSnapshot.role !== 'OWNER' || actorSnapshot.customRoleId) {
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Chỉ chủ cửa hàng được đổi quyền');
        }
        if (!isMfaAssuranceFresh(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt)) {
          throw new CanonicalApiException(
            403,
            'MFA_FRESH_AUTH_REQUIRED',
            'Vui lòng xác thực lại hai yếu tố'
          );
        }
        // Lock the same tenant-qualified row used for the update and its audit before-image.
        const [account] = await tx.$queryRaw<{ id: string; permission_profile: Profile }[]>`
          SELECT id, permission_profile FROM carrier_accounts
          WHERE merchant_id = ${merchant_id}::uuid AND id = ${id}::uuid
            AND environment IS NOT NULL AND permission_profile IS NOT NULL
          FOR UPDATE`;
        const audit = {
          merchant_id,
          user_id,
          actor: user_id,
          reason: auditCorrelationReason(correlation),
        };
        if (!account) {
          await tx.auditLog.create({
            data: {
              ...audit,
              entity_type: 'security',
              entity_id: 'carrier_account',
              action: 'carrier.permission_profile.denied',
            },
          });
          return null;
        }
        if (account.permission_profile !== profile) {
          await tx.carrierAccount.update({
            where: { merchant_id_id: { merchant_id, id: account.id } },
            data: { permission_profile: profile },
            select: { id: true },
          });
          await tx.auditLog.create({
            data: {
              ...audit,
              entity_type: 'carrier_account',
              entity_id: account.id,
              action: 'carrier.permission_profile.changed',
              old_value: snapshot(account.permission_profile),
              new_value: snapshot(profile),
            },
          });
        }
        return { id: account.id, permission_profile: profile };
      });
      if (!result) {
        throw new CanonicalApiException(
          404,
          'CARRIER_ACCOUNT_NOT_FOUND',
          'Không tìm thấy tài khoản hãng'
        );
      }
      return result;
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa xác nhận được kết quả đổi quyền',
        true,
        'Tải lại danh sách tài khoản để kiểm tra quyền hiện tại'
      );
    }
  }
}
