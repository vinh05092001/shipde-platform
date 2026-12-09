import { Injectable, HttpStatus, Inject, Optional, Logger } from '@nestjs/common';
import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { IVerificationDeliveryAdapter } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { VERIFICATION_ADAPTER } from '../auth/auth.tokens';
import { verifyPassword } from '../auth/password.util';
import { isMfaAssuranceFresh } from '../rbac/rbac.service';
import {
  UpdateMeDto,
  UpdatePreferencesDto,
  NotificationPreferencesDto,
  MeSessionContext,
  VerifyMyPhoneDto,
} from './me.dto';
import { auditCorrelationId } from '../audit/audit-correlation';
import { capabilityMap } from '../auth/capability-gate';
import { countUsage, LIMIT_KEYS, readLimits } from '../auth/shop-limits';
import { effectiveScopes } from '../rbac/system-owner-scope';

const VIETNAMESE_PHONE_REGEX = /^(0|\+84)[3|5|7|8|9][0-9]{8}$/;
const SUPPORTED_LANGUAGES = new Set(['vi', 'en']);
const PROFILE_PHONE_OTP_PURPOSE = 'PROFILE_PHONE';
const PHONE_OTP_TTL_MS = 15 * 60 * 1000;
const REAUTH_MAX_FAILURES = 5;

/** Stores Vietnamese mobile numbers in the local `0…` form so `+84…` and `0…` cannot both be saved. */
export function normalizeVietnamesePhone(phone: string): string {
  const trimmed = phone.trim();
  return trimmed.startsWith('+84') ? `0${trimmed.slice(3)}` : trimmed;
}

function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex');
}

export const DEFAULT_NOTIFICATION_PREFERENCES = {
  channels: {
    email: true,
    in_app: true,
    push: false,
  },
  digest_window_minutes: 15,
  subscriptions: {
    delivery_fail: true,
    rate_discrepancy: true,
    cod_overdue: true,
    claim_deadline_warning: true,
    abnormal_return: true,
    security_alerts: true,
    create_unknown: true,
  },
};

export function isValidIanaTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

@Injectable()
export class MeService {
  private readonly logger = new Logger(MeService.name);

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional()
    @Inject(RateLimitService)
    private readonly rateLimitService: RateLimitService = new RateLimitService(),
    @Optional()
    @Inject(VERIFICATION_ADAPTER)
    private readonly deliveryAdapter?: IVerificationDeliveryAdapter
  ) {}

  /**
   * GET /api/v1/me
   * Retrieve authenticated user profile, merchant metadata, and personal preferences (AC-PRO-01-01)
   */
  async getMe(userId: string, correlationId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        merchant: {
          select: {
            id: true,
            name: true,
            lifecycle_state: true,
          },
        },
      },
    });

    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }

    const notificationPreferences =
      (user.notification_preferences as any) || DEFAULT_NOTIFICATION_PREFERENCES;
    const entitlements = user.merchant_id ? await this.shopEntitlements(user.merchant_id) : null;

    return {
      data: {
        id: user.id,
        merchant_id: user.merchant_id,
        email: user.email,
        // FEAT-COM-09 D3: same rule as the notification email worker
        email_usable: Boolean(user.email && user.email_verified_at),
        phone: user.phone,
        phone_verified: Boolean(user.phone && user.phone_verified_at),
        full_name: user.full_name,
        role: user.role,
        status: user.status,
        avatar_url: user.avatar_url,
        language: user.language || 'vi',
        timezone: user.timezone || 'Asia/Ho_Chi_Minh',
        default_warehouse_id: user.default_warehouse_id,
        store_scopes: user.store_scopes || [],
        warehouse_scopes: user.warehouse_scopes || [],
        custom_role_id: user.custom_role_id,
        notification_preferences: notificationPreferences,
        merchant: user.merchant
          ? {
              id: user.merchant.id,
              name: user.merchant.name,
              // FEAT-ADM-05: the console shows a banner unless the shop is ACTIVE.
              lifecycle_state: user.merchant.lifecycle_state,
            }
          : null,
        // FEAT-ADM-06: lets the console hide disabled entry points; the server still enforces.
        capabilities: entitlements?.capabilities ?? null,
        shop_limits: entitlements?.limits ?? null,
        created_at: user.created_at.toISOString(),
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * FEAT-ADM-06: effective capabilities, and usage for each limit that is set (unset ones are
   * omitted). A read failure degrades to null so the profile still loads; enforcement is
   * server-side at each module, so a hidden entry point is a convenience, not the control.
   */
  private async shopEntitlements(merchantId: string) {
    try {
      const capabilities = await capabilityMap(this.prisma, merchantId);
      const { limits } = await readLimits(this.prisma, merchantId);
      const set = LIMIT_KEYS.filter((k) => limits[k] !== null);
      const used = await Promise.all(set.map((k) => countUsage(this.prisma, merchantId, k)));
      return {
        capabilities,
        limits: Object.fromEntries(
          set.map((k, i) => [
            k,
            {
              limit: limits[k] as number,
              used: used[i],
              reached: used[i] >= (limits[k] as number),
            },
          ])
        ),
      };
    } catch {
      return null;
    }
  }

  /**
   * PATCH /api/v1/me
   * Update personal profile with privilege escalation prevention & audit log (AC-PRO-01-02 to AC-PRO-01-08)
   */
  async updateMe(
    userId: string,
    dto: UpdateMeDto,
    clientIp: string,
    correlationId: string,
    session: MeSessionContext = {}
  ) {
    // BR-PRO-02: Privilege escalation prevention (AC-PRO-01-05)
    const forbiddenFields = [
      'role',
      'custom_role_id',
      'merchant_id',
      'store_scopes',
      'warehouse_scopes',
      'status',
    ];
    for (const field of forbiddenFields) {
      if ((dto as any)[field] !== undefined) {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'PRIVILEGE_ESCALATION_DENIED',
          'Không được phép thay đổi vai trò hoặc phạm vi quản trị qua thông tin cá nhân'
        );
      }
    }

    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: {
        merchant: {
          select: {
            id: true,
            name: true,
          },
        },
      },
    });

    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }

    // Validation
    const updates: any = {};

    // 1. Full name
    if (dto.full_name !== undefined) {
      const trimmedName = dto.full_name.trim();
      if (!trimmedName || trimmedName.length > 255) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Họ và tên không được để trống và tối đa 255 ký tự'
        );
      }
      updates.full_name = trimmedName;
    }

    // 2. Phone (security-1208 review P1-2). A new number is unverified until an OTP sent to it
    // is confirmed, so it cannot receive login or password-reset codes; the change needs recent
    // re-authentication and signs out the user's other sessions.
    let phoneChanged = false;
    if (dto.phone !== undefined) {
      let nextPhone: string | null = null;
      if (dto.phone !== null && dto.phone !== '') {
        const trimmedPhone = dto.phone.trim();
        if (!VIETNAMESE_PHONE_REGEX.test(trimmedPhone)) {
          throw new CanonicalApiException(
            HttpStatus.BAD_REQUEST,
            'INVALID_INPUT',
            'Số điện thoại không đúng định dạng Việt Nam'
          );
        }
        nextPhone = normalizeVietnamesePhone(trimmedPhone);
      }
      const currentPhone = user.phone ? normalizeVietnamesePhone(user.phone) : null;
      if (nextPhone !== currentPhone) {
        if (nextPhone) {
          // Check uniqueness across other users, in both stored forms
          const existing = await this.prisma.user.findFirst({
            where: {
              phone: { in: [nextPhone, `+84${nextPhone.slice(1)}`] },
              id: { not: userId },
            },
          });
          if (existing) {
            throw new CanonicalApiException(
              HttpStatus.CONFLICT,
              'PHONE_ALREADY_EXISTS',
              'Số điện thoại này đã được sử dụng bởi tài khoản khác'
            );
          }
        }
        await this.assertRecentReauthentication(user, dto.current_password, session);
        updates.phone = nextPhone;
        updates.phone_verified_at = null;
        phoneChanged = true;
      }
    }

    // 3. Avatar URL
    if (dto.avatar_url !== undefined) {
      if (dto.avatar_url === null || dto.avatar_url === '') {
        updates.avatar_url = null;
      } else {
        const trimmedUrl = dto.avatar_url.trim();
        if (trimmedUrl.length > 512) {
          throw new CanonicalApiException(
            HttpStatus.BAD_REQUEST,
            'INVALID_INPUT',
            'Đường dẫn ảnh đại diện tối đa 512 ký tự'
          );
        }
        updates.avatar_url = trimmedUrl;
      }
    }

    // 4. Language
    if (dto.language !== undefined) {
      if (!SUPPORTED_LANGUAGES.has(dto.language)) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Ngôn ngữ không được hỗ trợ. Vui lòng chọn vi hoặc en'
        );
      }
      updates.language = dto.language;
    }

    // 5. Timezone
    if (dto.timezone !== undefined) {
      if (!isValidIanaTimezone(dto.timezone)) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Múi giờ không hợp lệ theo chuẩn IANA'
        );
      }
      updates.timezone = dto.timezone;
    }

    // 6. Default warehouse (BR-PRO-06, AC-PRO-01-08)
    if (dto.default_warehouse_id !== undefined) {
      if (dto.default_warehouse_id === null || dto.default_warehouse_id === '') {
        updates.default_warehouse_id = null;
      } else {
        // The system Owner is shop-wide even with empty stored scopes (FEAT-WH-01).
        const scopes = effectiveScopes(user, user.warehouse_scopes);
        const hasWildcard = scopes.includes('*');
        if (!hasWildcard && !scopes.includes(dto.default_warehouse_id)) {
          throw new CanonicalApiException(
            HttpStatus.FORBIDDEN,
            'WAREHOUSE_SCOPE_UNAUTHORIZED',
            'Kho mặc định không thuộc phạm vi kho được phân quyền của bạn'
          );
        }
        updates.default_warehouse_id = dto.default_warehouse_id;
      }
    }

    // 7. Notification preferences (BR-PRO-03, AC-PRO-01-07)
    if (dto.notification_preferences !== undefined) {
      const mergedPrefs = await this.mergeAndValidateNotificationPreferences(
        user.notification_preferences,
        dto.notification_preferences,
        {
          merchantId: user.merchant_id,
          userId: user.id,
          clientIp,
          correlationId,
        }
      );
      updates.notification_preferences = mergedPrefs;
    }

    // Execute update in transaction with immutable audit log
    const oldSnapshot = {
      full_name: user.full_name,
      phone_present: Boolean(user.phone),
      avatar_url: user.avatar_url,
      language: user.language,
      timezone: user.timezone,
      default_warehouse_id: user.default_warehouse_id,
      notification_preferences: user.notification_preferences,
    };

    let phoneOtp = null as { otp: string; token: string } | null;
    let revokedSessions = 0;

    const updatedUser = await this.prisma.$transaction(async (tx) => {
      if (phoneChanged) {
        await this.lockPhoneState(tx, user, false);
        // Codes already issued for the old number must not verify or sign in anymore.
        await tx.verificationToken.updateMany({
          where: { user_id: userId, channel: 'phone', consumed_at: null },
          data: { consumed_at: new Date() },
        });
        const revoked = await tx.deviceSession.updateMany({
          where: {
            user_id: userId,
            status: 'ACTIVE',
            ...(session.sessionId ? { id: { not: session.sessionId } } : {}),
          },
          data: {
            status: 'REVOKED',
            is_revoked: true,
            revoked_at: new Date(),
            revoked_by: userId,
            revoke_reason: 'Phone number changed',
          },
        });
        revokedSessions = revoked?.count ?? 0;
        if (updates.phone) {
          phoneOtp = await this.createPhoneVerificationToken(tx, userId, updates.phone);
        }
      }

      const updated = await tx.user.update({
        where: { id: userId },
        data: updates,
        include: {
          merchant: {
            select: {
              id: true,
              name: true,
              lifecycle_state: true,
            },
          },
        },
      });

      const newSnapshot = {
        full_name: updated.full_name,
        phone_present: Boolean(updated.phone),
        avatar_url: updated.avatar_url,
        language: updated.language,
        timezone: updated.timezone,
        default_warehouse_id: updated.default_warehouse_id,
        notification_preferences: updated.notification_preferences,
      };

      await tx.auditLog.create({
        data: {
          merchant_id: updated.merchant_id,
          user_id: updated.id,
          actor: updated.full_name || updated.email || updated.id,
          action: 'PROFILE_UPDATED',
          entity_type: 'User',
          entity_id: updated.id,
          old_value: oldSnapshot,
          new_value: newSnapshot,
          ip_address: clientIp,
          reason: 'Cập nhật thông tin cá nhân',
        },
      });

      if (phoneChanged) {
        await tx.auditLog.create({
          data: {
            merchant_id: updated.merchant_id,
            user_id: updated.id,
            actor: `user:${updated.id}`,
            action: 'PROFILE_PHONE_CHANGED',
            entity_type: 'User',
            entity_id: updated.id,
            old_value: {
              phone_present: Boolean(user.phone),
              phone_verified: Boolean(user.phone_verified_at),
            },
            new_value: {
              phone_present: Boolean(updated.phone),
              phone_verified: false,
              other_sessions_revoked: revokedSessions,
            },
            ip_address: clientIp,
            reason: 'Đổi số điện thoại: cần xác minh lại bằng OTP',
          },
        });
      }

      return updated;
    });

    const phoneVerificationSent =
      phoneOtp && updatedUser.phone
        ? await this.dispatchPhoneOtp(updatedUser.phone, phoneOtp)
        : false;

    return {
      data: {
        id: updatedUser.id,
        merchant_id: updatedUser.merchant_id,
        email: updatedUser.email,
        phone: updatedUser.phone,
        phone_verified: Boolean(updatedUser.phone && updatedUser.phone_verified_at),
        phone_verification_sent: phoneVerificationSent,
        other_sessions_revoked: revokedSessions,
        full_name: updatedUser.full_name,
        role: updatedUser.role,
        status: updatedUser.status,
        avatar_url: updatedUser.avatar_url,
        language: updatedUser.language || 'vi',
        timezone: updatedUser.timezone || 'Asia/Ho_Chi_Minh',
        default_warehouse_id: updatedUser.default_warehouse_id,
        store_scopes: updatedUser.store_scopes || [],
        warehouse_scopes: updatedUser.warehouse_scopes || [],
        custom_role_id: updatedUser.custom_role_id,
        notification_preferences:
          updatedUser.notification_preferences || DEFAULT_NOTIFICATION_PREFERENCES,
        merchant: updatedUser.merchant
          ? {
              id: updatedUser.merchant.id,
              name: updatedUser.merchant.name,
              lifecycle_state: updatedUser.merchant.lifecycle_state,
            }
          : null,
        created_at: updatedUser.created_at.toISOString(),
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * POST /api/v1/me/phone/verification
   * Send (again) an OTP to the user's own unverified phone number (security-1208 P1-2).
   */
  async requestPhoneVerification(userId: string, clientIp: string, correlationId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }
    if (!user.phone) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'PHONE_MISSING',
        'Bạn chưa có số điện thoại để xác minh'
      );
    }
    if (user.phone_verified_at) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'PHONE_ALREADY_VERIFIED',
        'Số điện thoại đã được xác minh'
      );
    }
    const rateCheck = await this.rateLimitService.checkResendLimit(user.phone, 'phone');
    if (!rateCheck.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        rateCheck.reason || 'Vui lòng chờ trước khi yêu cầu gửi lại mã',
        true,
        `Vui lòng chờ ${rateCheck.retryAfterSeconds || 60} giây`,
        undefined,
        rateCheck.retryAfterSeconds
      );
    }
    await this.rateLimitService.recordResendAttempt(user.phone, 'phone', 60);

    const phone = user.phone;
    const issued = await this.prisma.$transaction(async (tx) => {
      await this.lockPhoneState(tx, user, true);
      await tx.verificationToken.updateMany({
        where: {
          user_id: userId,
          identifier: phone,
          channel: 'phone',
          purpose: PROFILE_PHONE_OTP_PURPOSE,
          consumed_at: null,
        },
        data: { consumed_at: new Date() },
      });
      const created = await this.createPhoneVerificationToken(tx, userId, phone);
      await tx.auditLog.create({
        data: {
          merchant_id: user.merchant_id,
          user_id: user.id,
          actor: `user:${user.id}`,
          action: 'PROFILE_PHONE_VERIFICATION_REQUESTED',
          entity_type: 'User',
          entity_id: user.id,
          ip_address: clientIp,
          reason: 'Yêu cầu gửi mã xác minh số điện thoại',
        },
      });
      return created;
    });
    if (!(await this.dispatchPhoneOtp(phone, issued))) {
      throw new CanonicalApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'SERVICE_UNAVAILABLE',
        'Chưa gửi được mã OTP. Vui lòng thử lại sau.',
        true
      );
    }

    return {
      data: { status: 'SENT' as const, channel: 'phone' as const, cooldown_seconds: 60 },
      meta: { correlation_id: correlationId },
    };
  }

  /**
   * POST /api/v1/me/phone/verify
   * Confirm the OTP sent to the user's own phone; only then can the number be used for OTP
   * login or password reset (security-1208 P1-2).
   */
  async verifyMyPhone(
    userId: string,
    dto: VerifyMyPhoneDto,
    clientIp: string,
    correlationId: string
  ) {
    const rawOtp = typeof dto?.otp === 'string' ? dto.otp.trim() : '';
    if (!/^[0-9]{6}$/.test(rawOtp)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_INPUT',
        'Mã OTP gồm 6 chữ số'
      );
    }
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }
    if (!user.phone) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'PHONE_MISSING',
        'Bạn chưa có số điện thoại để xác minh'
      );
    }
    if (user.phone_verified_at) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'PHONE_ALREADY_VERIFIED',
        'Số điện thoại đã được xác minh'
      );
    }
    const phone = user.phone;
    const limit = await this.rateLimitService.checkOtpAttemptLimit(phone);
    if (!limit.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        limit.reason || 'Quá nhiều lần thử mã OTP không chính xác. Vui lòng yêu cầu mã mới.',
        true,
        `Vui lòng chờ ${limit.retryAfterSeconds || 900} giây`,
        undefined,
        limit.retryAfterSeconds
      );
    }

    const tokenRecord = await this.prisma.verificationToken.findFirst({
      where: {
        user_id: userId,
        identifier: phone,
        channel: 'phone',
        purpose: PROFILE_PHONE_OTP_PURPOSE,
        consumed_at: null,
      },
      orderBy: { created_at: 'desc' },
    });
    if (!tokenRecord || tokenRecord.expires_at < new Date()) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'OTP_EXPIRED',
        'Mã OTP đã hết hạn hoặc không tồn tại',
        false,
        'Vui lòng yêu cầu gửi mã OTP mới'
      );
    }
    if (tokenRecord.otp !== hashSecret(rawOtp)) {
      const failCount = await this.rateLimitService.recordOtpFailure(phone);
      if (failCount >= 5) {
        await this.prisma.verificationToken.update({
          where: { id: tokenRecord.id },
          data: { consumed_at: new Date() },
        });
      }
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_OTP',
        `Mã OTP không chính xác (còn ${Math.max(0, 5 - failCount)} lần thử)`,
        false,
        'Vui lòng kiểm tra lại mã OTP vừa nhận qua SMS'
      );
    }
    await this.rateLimitService.resetOtpAttempts(phone);

    const verifiedAt = new Date();
    await this.prisma.$transaction(async (tx) => {
      await this.lockPhoneState(tx, user, true);
      const consumed = await tx.verificationToken.updateMany({
        where: {
          id: tokenRecord.id,
          expires_at: { gt: verifiedAt },
          consumed_at: null,
        },
        data: { consumed_at: verifiedAt },
      });
      if (!consumed?.count) {
        throw new CanonicalApiException(
          HttpStatus.GONE,
          'OTP_ALREADY_CONSUMED',
          'Mã OTP này đã được sử dụng',
          false,
          'Vui lòng yêu cầu gửi mã OTP mới'
        );
      }
      // Bind to the number the code was sent to: a phone change in between leaves it unverified.
      const updated = await tx.user.updateMany({
        where: { id: userId, phone },
        data: { phone_verified_at: verifiedAt },
      });
      if (!updated?.count) {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'PHONE_CHANGED',
          'Số điện thoại đã thay đổi. Vui lòng yêu cầu mã mới.'
        );
      }
      await tx.auditLog.create({
        data: {
          merchant_id: user.merchant_id,
          user_id: user.id,
          actor: `user:${user.id}`,
          action: 'PROFILE_PHONE_VERIFIED',
          entity_type: 'User',
          entity_id: user.id,
          new_value: { phone_verified: true },
          ip_address: clientIp,
          reason: 'Xác minh số điện thoại bằng OTP',
        },
      });
    });

    return {
      data: { phone, phone_verified: true },
      meta: { correlation_id: correlationId },
    };
  }

  /**
   * A phone change needs the current password, or MFA verified within the fresh window.
   * Wrong passwords count toward a per-user limit so a stolen session cannot guess it.
   */
  private async assertRecentReauthentication(
    user: { id: string; password_hash?: string | null },
    currentPassword: string | undefined,
    session: MeSessionContext
  ) {
    if (!currentPassword && isMfaAssuranceFresh(session.authAssurance, session.mfaVerifiedAt)) {
      return;
    }
    if (!currentPassword) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'REAUTH_REQUIRED',
        'Vui lòng nhập mật khẩu hiện tại để đổi số điện thoại',
        false,
        'Nhập mật khẩu hiện tại rồi lưu lại'
      );
    }
    const limiterKey = `reauth:${user.id}`;
    const limit = await this.rateLimitService.checkOtpAttemptLimit(limiterKey);
    if (!limit.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        'Quá nhiều lần nhập sai mật khẩu. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${limit.retryAfterSeconds || 900} giây`,
        undefined,
        limit.retryAfterSeconds
      );
    }
    const matches = user.password_hash
      ? await verifyPassword(currentPassword, user.password_hash).catch(() => false)
      : false;
    if (!matches) {
      const failures = await this.rateLimitService.recordOtpFailure(limiterKey);
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'INVALID_CURRENT_PASSWORD',
        `Mật khẩu hiện tại không đúng (còn ${Math.max(0, REAUTH_MAX_FAILURES - failures)} lần thử)`,
        false,
        'Kiểm tra lại mật khẩu hiện tại'
      );
    }
    await this.rateLimitService.resetOtpAttempts(limiterKey);
  }

  /** Serialize profile and registration verification against the owning user before token writes. */
  private async lockPhoneState(
    tx: Prisma.TransactionClient,
    user: { id: string; merchant_id: string | null; phone: string | null },
    requireUnverified: boolean
  ) {
    const [locked] = await tx.$queryRaw<{ phone: string | null; phone_verified_at: Date | null }[]>`
      SELECT phone, phone_verified_at FROM users
      WHERE id = ${user.id}::uuid AND merchant_id IS NOT DISTINCT FROM ${user.merchant_id}::uuid
      FOR NO KEY UPDATE`;
    if (!locked || locked.phone !== user.phone) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'PHONE_CHANGED',
        'Số điện thoại đã thay đổi. Vui lòng yêu cầu mã mới.'
      );
    }
    if (requireUnverified && locked.phone_verified_at) {
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'PHONE_ALREADY_VERIFIED',
        'Số điện thoại đã được xác minh'
      );
    }
  }

  private async createPhoneVerificationToken(
    tx: Prisma.TransactionClient,
    userId: string,
    phone: string
  ) {
    const otp = randomInt(100000, 1000000).toString();
    const token = randomBytes(16).toString('hex');
    await tx.verificationToken.create({
      data: {
        user_id: userId,
        token: hashSecret(token),
        channel: 'phone',
        identifier: phone,
        otp: hashSecret(otp),
        purpose: PROFILE_PHONE_OTP_PURPOSE,
        expires_at: new Date(Date.now() + PHONE_OTP_TTL_MS),
      },
    });
    return { otp, token };
  }

  /** Delivery failure leaves the number unverified; the user can ask for a new code. */
  private async dispatchPhoneOtp(phone: string, issued: { otp: string; token: string }) {
    if (!this.deliveryAdapter) return false;
    try {
      const result = await this.deliveryAdapter.sendVerification({
        channel: 'phone',
        recipient: phone,
        otp: issued.otp,
        token: issued.token,
      });
      return result.success;
    } catch {
      this.logger.warn('Phone verification delivery failed');
      return false;
    }
  }

  /**
   * GET /api/v1/me/preferences
   * Retrieve personal preferences (AC-PRO-01-06)
   */
  async getMyPreferences(userId: string, correlationId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }

    return {
      data: {
        language: user.language || 'vi',
        timezone: user.timezone || 'Asia/Ho_Chi_Minh',
        default_warehouse_id: user.default_warehouse_id,
        notification_preferences: user.notification_preferences || DEFAULT_NOTIFICATION_PREFERENCES,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * PATCH /api/v1/me/preferences
   * Update personal preferences (AC-PRO-01-06, AC-PRO-01-07, AC-PRO-01-08)
   */
  async updateMyPreferences(
    userId: string,
    dto: UpdatePreferencesDto,
    clientIp: string,
    correlationId: string
  ) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
    });

    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Người dùng không tồn tại hoặc phiên đăng nhập không hợp lệ'
      );
    }

    const updates: any = {};

    if (dto.language !== undefined) {
      if (!SUPPORTED_LANGUAGES.has(dto.language)) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Ngôn ngữ không được hỗ trợ. Vui lòng chọn vi hoặc en'
        );
      }
      updates.language = dto.language;
    }

    if (dto.timezone !== undefined) {
      if (!isValidIanaTimezone(dto.timezone)) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_INPUT',
          'Múi giờ không hợp lệ theo chuẩn IANA'
        );
      }
      updates.timezone = dto.timezone;
    }

    if (dto.default_warehouse_id !== undefined) {
      if (dto.default_warehouse_id === null || dto.default_warehouse_id === '') {
        updates.default_warehouse_id = null;
      } else {
        const scopes = user.warehouse_scopes || [];
        const hasWildcard = scopes.includes('*');
        if (!hasWildcard && !scopes.includes(dto.default_warehouse_id)) {
          throw new CanonicalApiException(
            HttpStatus.FORBIDDEN,
            'WAREHOUSE_SCOPE_UNAUTHORIZED',
            'Kho mặc định không thuộc phạm vi kho được phân quyền của bạn'
          );
        }
        updates.default_warehouse_id = dto.default_warehouse_id;
      }
    }

    if (dto.notification_preferences !== undefined) {
      const mergedPrefs = await this.mergeAndValidateNotificationPreferences(
        user.notification_preferences,
        dto.notification_preferences,
        {
          merchantId: user.merchant_id,
          userId: user.id,
          clientIp,
          correlationId,
        }
      );
      updates.notification_preferences = mergedPrefs;
    }

    const oldSnapshot = {
      language: user.language,
      timezone: user.timezone,
      default_warehouse_id: user.default_warehouse_id,
      notification_preferences: user.notification_preferences,
    };

    const updatedUser = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.user.update({
        where: { id: userId },
        data: updates,
      });

      const newSnapshot = {
        language: updated.language,
        timezone: updated.timezone,
        default_warehouse_id: updated.default_warehouse_id,
        notification_preferences: updated.notification_preferences,
      };

      await tx.auditLog.create({
        data: {
          merchant_id: updated.merchant_id,
          user_id: updated.id,
          actor: updated.full_name || updated.email || updated.id,
          action: 'PREFERENCES_UPDATED',
          entity_type: 'User',
          entity_id: updated.id,
          old_value: oldSnapshot,
          new_value: newSnapshot,
          ip_address: clientIp,
          reason: 'Cập nhật tùy chọn cá nhân',
        },
      });

      return updated;
    });

    return {
      data: {
        language: updatedUser.language || 'vi',
        timezone: updatedUser.timezone || 'Asia/Ho_Chi_Minh',
        default_warehouse_id: updatedUser.default_warehouse_id,
        notification_preferences:
          updatedUser.notification_preferences || DEFAULT_NOTIFICATION_PREFERENCES,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * Helper to merge and strictly validate notification preferences per BR-PRO-03 / FEAT-COM-09 D3
   */
  private async mergeAndValidateNotificationPreferences(
    current: any,
    incoming: NotificationPreferencesDto,
    auditCtx?: {
      merchantId: string | null;
      userId: string;
      clientIp: string;
      correlationId: string;
    }
  ) {
    const base = current || DEFAULT_NOTIFICATION_PREFERENCES;
    const channels = {
      ...base.channels,
      ...(incoming.channels || {}),
    };

    const digest_window_minutes =
      incoming.digest_window_minutes !== undefined
        ? incoming.digest_window_minutes
        : base.digest_window_minutes || 15;

    const subscriptions = {
      ...base.subscriptions,
      ...(incoming.subscriptions || {}),
    };

    // BR-PRO-03 & FEAT-COM-09 D3: Critical alert inviolability + immutable audit on rejection
    if (incoming.subscriptions) {
      const attemptedKeys: string[] = [];
      if (incoming.subscriptions.security_alerts === false) attemptedKeys.push('security_alerts');
      if (incoming.subscriptions.create_unknown === false) attemptedKeys.push('create_unknown');
      if (incoming.subscriptions.claim_deadline_warning === false) {
        attemptedKeys.push('claim_deadline_warning');
      }
      if (attemptedKeys.length > 0) {
        if (auditCtx && this.prisma.auditLog?.create) {
          await this.prisma.auditLog.create({
            data: {
              merchant_id: auditCtx.merchantId,
              user_id: auditCtx.userId,
              // Stable ID: a display name can be blank, and the email must stay out of audits
              actor: auditCtx.userId,
              action: 'PROTECTED_PREFERENCE_WRITE_REJECTED',
              entity_type: 'User',
              entity_id: auditCtx.userId,
              new_value: {
                attempted_keys: attemptedKeys,
                outcome: 'REJECTED',
                correlation_id: auditCorrelationId(auditCtx.correlationId),
              },
              ip_address: auditCtx.clientIp,
              reason: 'Rejected attempt to disable protected notification subscription (D3)',
            },
          });
        }
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'CANNOT_DISABLE_CRITICAL_NOTIFICATIONS',
          'Không thể tắt cảnh báo bảo mật, sự cố tạo đơn và hạn chót khiếu nại (bắt buộc theo quy định an toàn vận hành)',
          false,
          undefined,
          attemptedKeys.map((key) => ({
            field: `notification_preferences.subscriptions.${key}`,
            code: 'PROTECTED_SUBSCRIPTION_CANNOT_DISABLE',
            message: `${key} không thể tắt`,
          }))
        );
      }
    }

    // Always guarantee critical alerts remain true
    subscriptions.security_alerts = true;
    subscriptions.create_unknown = true;
    subscriptions.claim_deadline_warning = true;

    return {
      channels,
      digest_window_minutes,
      subscriptions,
    };
  }
}
