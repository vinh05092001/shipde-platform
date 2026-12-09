import {
  generateTotpSecret,
  generateTotpCode,
  verifyTotpCode,
  generateProvisioningUri,
  encryptMfaSecret,
  decryptMfaSecret,
  generateRecoveryCodes,
  hashRecoveryCode,
} from './totp.util';
import {
  resolveMfaEncryptionKey,
  resolveAuditIdentifierHmacKey,
  normalizeCorrelationId,
} from '@shipde/config';
import {
  NOTIFICATION_EVENT,
  NotificationEventType,
  buildNotificationOutboxKey,
} from '@shipde/contracts';
import { OutboxStatusEnum } from '@prisma/client';
import type { Merchant, Prisma } from '@prisma/client';
import {
  Injectable,
  Inject,
  BadRequestException,
  HttpException,
  HttpStatus,
  Optional,
} from '@nestjs/common';
import { randomBytes, createHash, randomInt, randomUUID, createHmac } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { RateLimitService } from './rate-limit.service';
import { hashPassword, verifyPassword } from './password.util';
import { resolveAccessTokenSecret, signAccessToken } from './token.util';
import { VERIFICATION_ADAPTER } from './auth.tokens';
import type { IVerificationDeliveryAdapter, VerificationMessage } from '@shipde/contracts';
import { formatStructuredLog, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { RoleEnum } from '@prisma/client';
import { enrollmentRequiredMessage, lockMfaEnrollmentPolicy } from './mfa-enrollment-policy';
import { AdminCreateShopDto, AdminListShopsQuery, AdminCreatedShopResult } from './admin-shops.dto';

export type { AdminCreateShopDto, AdminListShopsQuery, AdminCreatedShopResult };

type LoginMerchant = Pick<
  Merchant,
  'id' | 'name' | 'code' | 'status' | 'lifecycle_state' | 'created_at'
>;

export interface RegisterDto {
  merchant_name: string;
  full_name: string;
  email?: string;
  phone?: string;
  password: string;
  terms_accepted: boolean;
  terms_version: string;
}

export interface VerifyEmailDto {
  token: string;
}

export interface VerifyPhoneDto {
  phone: string;
  otp: string;
}

export interface ResendVerificationDto {
  identifier: string;
  channel: 'email' | 'phone';
}

export interface ForgotPasswordDto {
  identifier: string;
  channel?: 'email' | 'phone';
}

export interface MfaSetupDto {
  password?: string;
}

export interface MfaSetupVerifyDto {
  code?: string;
}

export interface MfaChallengeVerifyDto {
  challenge_id?: string;
  code?: string;
}

export interface MfaRecoveryVerifyDto {
  challenge_id?: string;
  recovery_code?: string;
}

export interface MfaRegenerateRecoveryCodesDto {
  password?: string;
  code?: string;
}

export interface VerifyResetTokenDto {
  token: string;
}

export interface ResetPasswordDto {
  token: string;
  password: string;
  password_confirm: string;
}

export interface LoginDto {
  identifier: string;
  password: string;
  remember_device?: boolean;
}

export interface LoginOtpRequestDto {
  identifier: string;
}

export interface LoginOtpVerifyDto {
  identifier: string;
  otp: string;
}

type LoginSessionUser = {
  id: string;
  merchant_id: string | null;
  full_name: string;
  email: string | null;
  phone: string | null;
  role: RoleEnum;
  status: string;
  email_verified_at: Date | null;
  phone_verified_at: Date | null;
  created_at: Date;
};

/** The shop row comes only from the in-transaction lock, never from an unlocked user read. */
type LockedLoginSessionUser = LoginSessionUser & { merchant: LoginMerchant | null };

type LoginPrimary = { method: 'PASSWORD'; verifiedHash: string } | { method: 'OTP' };

/** Max failed OTP verify attempts per identifier before the token is consumed (BR-AUTH-12). */
const OTP_MAX_VERIFY_ATTEMPTS = 5;

// Older challenges have no primary-method marker. Treat them as password-backed on reset.
const PASSWORD_MFA_PURPOSE = 'MFA_LOGIN';
const OTP_MFA_PURPOSE = 'MFA_LOGIN_OTP';

// Match the audit privacy rule without depending on a module that imports AuthService.
function mfaAuditCorrelationId(value?: string): string | null {
  return value?.length === 36 && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
    ? value
    : null;
}

/** Roles that never receive a session without MFA (FEAT-AUTH-05, security review 09/12 P1-1). */
export function isMfaRequiredRole(role: RoleEnum | string | null | undefined): boolean {
  return role === RoleEnum.OWNER || role === RoleEnum.PLATFORM_ADMIN;
}

/**
 * FEAT-ADM-07 D6: a user without an ACTIVE factor must enroll when the role requires MFA, the
 * shop requires it for all staff, or an administrator reset the user's MFA. Login applies it to
 * the locked policy row; `/auth/mfa/status` applies it to a plain read.
 */
export function isMfaEnrollmentRequired(
  role: RoleEnum | string | null | undefined,
  policy: { require_mfa_all_staff: boolean; mfa_enrollment_required_at: Date | null } | null
): boolean {
  return (
    isMfaRequiredRole(role) ||
    policy?.require_mfa_all_staff === true ||
    (policy?.mfa_enrollment_required_at ?? null) !== null
  );
}

export interface CanonicalFieldError {
  field: string;
  code: string;
  message: string;
}

export class CanonicalApiException extends HttpException {
  constructor(
    statusCode: number,
    public readonly code: string,
    message: string,
    public readonly retryable = false,
    public readonly next_action?: string,
    public readonly fields?: CanonicalFieldError[],
    public readonly retryAfterSeconds?: number,
    public readonly extra?: Record<string, unknown>
  ) {
    super(
      {
        error: {
          code,
          message,
          retryable,
          next_action,
          fields,
          ...(retryAfterSeconds !== undefined && { cooldown_seconds: retryAfterSeconds }),
          ...(extra || {}),
        },
      },
      statusCode
    );
  }
}

@Injectable()
export class AuthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RateLimitService) private readonly rateLimitService: RateLimitService,
    @Optional()
    @Inject(VERIFICATION_ADAPTER)
    private readonly deliveryAdapter?: IVerificationDeliveryAdapter,
    @Optional()
    @Inject(APP_CONFIG)
    private readonly config?: AppConfig
  ) {}

  /**
   * Register a new merchant shop and owner user (FEAT-AUTH-01 / BR-AUTH-01..10)
   */
  async register(dto: RegisterDto, clientIp: string, correlationId: string) {
    const fields: CanonicalFieldError[] = [];

    // 1. Basic field validation (BR-AUTH-01)
    if (!dto.merchant_name || dto.merchant_name.trim().length < 2) {
      fields.push({
        field: 'merchant_name',
        code: 'REQUIRED',
        message: 'Tên cửa hàng phải có ít nhất 2 ký tự',
      });
    }

    if (!dto.full_name || dto.full_name.trim().length < 2) {
      fields.push({
        field: 'full_name',
        code: 'REQUIRED',
        message: 'Họ và tên người đại diện phải có ít nhất 2 ký tự',
      });
    }

    const email = dto.email ? dto.email.trim().toLowerCase() : undefined;
    const phone = dto.phone ? dto.phone.trim() : undefined;

    if (!email && !phone) {
      fields.push({
        field: 'email',
        code: 'REQUIRED',
        message: 'Phải cung cấp ít nhất email hoặc số điện thoại',
      });
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fields.push({
        field: 'email',
        code: 'INVALID_FORMAT',
        message: 'Định dạng email không hợp lệ',
      });
    }

    if (phone && !/^(0|\+84)[3|5|7|8|9][0-9]{8}$/.test(phone.replace(/\s+/g, ''))) {
      fields.push({
        field: 'phone',
        code: 'INVALID_FORMAT',
        message: 'Số điện thoại không hợp lệ theo định dạng Việt Nam',
      });
    }

    // Minimum password policy (BR-AUTH-05: >= 8 chars)
    if (!dto.password || dto.password.length < 8) {
      fields.push({
        field: 'password',
        code: 'TOO_SHORT',
        message: 'Mật khẩu phải có độ dài tối thiểu 8 ký tự',
      });
    }

    // Terms acceptance check (BR-AUTH-04)
    if (dto.terms_accepted !== true || !dto.terms_version) {
      fields.push({
        field: 'terms_accepted',
        code: 'TERMS_NOT_ACCEPTED',
        message: 'Bạn phải đồng ý với Điều khoản dịch vụ và Chính sách bảo mật',
      });
    }

    if (fields.length > 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu đăng ký không hợp lệ',
        false,
        'Vui lòng sửa các trường bị lỗi và thử lại',
        fields
      );
    }

    this.assertVerificationDeliveryAvailable();

    // 2. Anti-abuse Rate Limiting (BR-AUTH-07)
    const rateLimitCheck = await this.rateLimitService.checkRegistrationLimit(
      clientIp,
      email,
      phone
    );

    if (!rateLimitCheck.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_REGISTER_RATE_LIMITED',
        resource: 'auth/register',
        correlationId,
        ipAddress: this.hashIp(clientIp),
      });

      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        rateLimitCheck.reason || 'Quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${rateLimitCheck.retryAfterSeconds || 3600} giây trước khi thử lại`,
        undefined,
        rateLimitCheck.retryAfterSeconds
      );
    }

    // Charge the submitted contacts consistently, regardless of account state.
    await this.rateLimitService.recordRegistrationAttempt(clientIp, email, phone);

    // Hash before the uniqueness check so new and existing identifiers cost the same time.
    const passwordHash = await hashPassword(dto.password);

    // 3. Global Uniqueness Check (BR-AUTH-03)
    const existingUsers = await this.prisma.user.findMany({
      where: {
        OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])],
      },
    });

    const conflictResponse = await this.resolveExistingAccountConflict(
      existingUsers,
      email,
      phone,
      clientIp,
      correlationId
    );
    if (conflictResponse) {
      return conflictResponse;
    }

    // 5. Atomic Creation of Merchant and User with Merchant Code Collision Retry (BR-AUTH-01, BR-AUTH-02, BR-AUTH-10)
    let merchant: { id: string } | null = null;
    let user: {
      id: string;
      merchant_id: string | null;
      email: string | null;
      phone: string | null;
    } | null = null;
    let lastError: unknown = null;

    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const merchantCode = this.generateMerchantCode(dto.merchant_name);
        const created = await this.prisma.$transaction(async (tx) => {
          const newMerchant = await tx.merchant.create({
            data: {
              name: dto.merchant_name.trim(),
              code: merchantCode,
              status: 'active',
            },
          });

          const newUser = await tx.user.create({
            data: {
              merchant_id: newMerchant.id,
              full_name: dto.full_name.trim(),
              email: email || null,
              phone: phone || null,
              password_hash: passwordHash,
              role: RoleEnum.OWNER,
              status: 'pending_verification',
              terms_accepted_at: new Date(),
              terms_version: dto.terms_version,
            },
          });

          return { merchant: newMerchant, user: newUser };
        });

        merchant = created.merchant;
        user = created.user;
        break;
      } catch (err: unknown) {
        lastError = err;
        if (this.isUniqueConstraintViolation(err)) {
          const target = (err as { meta?: { target?: string[] | string } })?.meta?.target;
          const isMerchantCodeCollision =
            (Array.isArray(target) && target.includes('code')) ||
            (typeof target === 'string' && target.includes('merchants_code_key'));

          if (isMerchantCodeCollision) {
            // Slug + random code collided on merchant. Retry with fresh random code!
            continue;
          }

          // User identifier concurrency race (BR-AUTH-10)
          const raced = await this.prisma.user.findMany({
            where: {
              OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])],
            },
          });
          const racedResponse = await this.resolveExistingAccountConflict(
            raced,
            email,
            phone,
            clientIp,
            correlationId
          );
          if (racedResponse) {
            return racedResponse;
          }
        }
        throw err;
      }
    }

    if (!merchant || !user) {
      throw (
        lastError ||
        new Error('Failed to create merchant and owner account due to unresolvable code collision.')
      );
    }

    // Issue tokens and dispatch
    const messages = await this.issueRegistrationTokens(user.id, email, phone);

    // Audit log (BR-AUTH-09)
    await this.logAudit({
      merchantId: merchant.id,
      userId: user.id,
      actor: this.hashIp(clientIp),
      action: 'AUTH_REGISTER_SUCCESS',
      resource: `user:${user.id}`,
      details: {
        email: user.email ? this.hashIdentifierForAudit(user.email) : undefined,
        phone: user.phone ? this.hashIdentifierForAudit(user.phone) : undefined,
      },
      correlationId,
      ipAddress: this.hashIp(clientIp),
    });

    this.dispatchRegistration(user, messages, correlationId);
    return this.registrationAccepted(email, phone, correlationId);
  }

  /**
   * Leak-scrape P1-2: every accepted registration (new, pending retry, or an identifier that already
   * has an account) gets this same body, so the response never reveals whether an account exists.
   * Only the identifiers the caller submitted are echoed back.
   */
  private registrationAccepted(
    email: string | undefined,
    phone: string | undefined,
    correlationId: string
  ) {
    return {
      data: {
        status: 'PENDING_VERIFICATION' as const,
        email,
        phone,
        message: 'Kiểm tra email hoặc tin nhắn để xem hướng dẫn tiếp theo.',
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * Verify Email Link Token (BR-AUTH-02, BR-AUTH-06)
   */
  async verifyEmail(dto: VerifyEmailDto, correlationId: string) {
    if (!dto.token || dto.token.trim().length === 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mã token xác thực không được để trống',
        false
      );
    }

    const rawToken = dto.token.trim();
    const hashedToken = this.hashSecret(rawToken);

    // Look up by raw token or hashed digest (backward compatible with seed fixtures).
    // FEAT-AUTH-03 (BR-AUTH-12): only VERIFICATION-purpose tokens may activate an
    // account; a LOGIN OTP can never be used here and vice versa.
    const tokenRecord = await this.prisma.verificationToken.findFirst({
      where: {
        token: { in: [rawToken, hashedToken] },
        channel: 'email',
        purpose: 'VERIFICATION',
      },
      include: {
        user: true,
      },
    });

    if (!tokenRecord) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_TOKEN',
        'Mã xác thực không hợp lệ hoặc không tồn tại',
        false,
        'Vui lòng kiểm tra lại liên kết hoặc yêu cầu gửi lại mã xác thực'
      );
    }

    if (tokenRecord.consumed_at !== null) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'TOKEN_ALREADY_CONSUMED',
        'Mã xác thực này đã được sử dụng trước đó',
        false,
        'Vui lòng đăng nhập hoặc yêu cầu mã xác thực mới nếu chưa kích hoạt'
      );
    }

    if (tokenRecord.expires_at < new Date()) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'TOKEN_EXPIRED',
        'Mã xác thực đã hết hạn',
        false,
        'Vui lòng yêu cầu gửi lại mã xác thực mới'
      );
    }

    const updatedUser = await this.prisma.$transaction(async (tx) => {
      const currentUser = await tx.user.findUnique({
        where: { id: tokenRecord.user_id },
        select: { id: true, status: true },
      });

      if (!currentUser || currentUser.status === 'disabled') {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'AUTH_ACCOUNT_DISABLED',
          'Tài khoản đã bị vô hiệu hóa.',
          false,
          'Liên hệ chủ cửa hàng hoặc CSKH Ship Dễ để biết thêm chi tiết'
        );
      }

      if (currentUser.status === 'suspended') {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'AUTH_ACCOUNT_SUSPENDED',
          'Tài khoản đã bị tạm ngưng. Vui lòng liên hệ bộ phận hỗ trợ Ship Dễ.',
          false,
          'Liên hệ CSKH Ship Dễ để được hỗ trợ kích hoạt lại tài khoản'
        );
      }

      await tx.verificationToken.update({
        where: { id: tokenRecord.id },
        data: { consumed_at: new Date() },
      });

      return tx.user.update({
        where: { id: tokenRecord.user_id },
        data: {
          email_verified_at: new Date(),
          ...(currentUser.status === 'pending_verification' ? { status: 'active' } : {}),
        },
      });
    });

    await this.logAudit({
      merchantId: updatedUser.merchant_id,
      userId: updatedUser.id,
      actor: `user:${updatedUser.id}`,
      action: 'AUTH_VERIFY_EMAIL_SUCCESS',
      resource: `user:${updatedUser.id}`,
      correlationId,
    });

    return {
      data: {
        user_id: updatedUser.id,
        merchant_id: updatedUser.merchant_id,
        status:
          updatedUser.status === 'active' ? ('ACTIVE' as const) : ('PENDING_VERIFICATION' as const),
        channel: 'email' as const,
        verified: true,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * Verify Phone OTP with Bounded Attempts (BR-AUTH-02, BR-AUTH-06)
   */
  async verifyPhone(dto: VerifyPhoneDto, correlationId: string) {
    if (!dto.phone || !dto.otp) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Số điện thoại và mã OTP không được để trống',
        false
      );
    }

    const phone = dto.phone.trim();
    const rawOtp = dto.otp.trim();

    // Check brute-force attempt limits (max 5 failed attempts per window)
    const otpLimit = await this.rateLimitService.checkOtpAttemptLimit(phone);
    if (!otpLimit.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        otpLimit.reason || 'Quá nhiều lần thử mã OTP không chính xác. Vui lòng yêu cầu mã mới.',
        true,
        `Vui lòng chờ ${otpLimit.retryAfterSeconds || 900} giây`,
        undefined,
        otpLimit.retryAfterSeconds
      );
    }

    // Look up latest verification token for this phone.
    // FEAT-AUTH-03 (BR-AUTH-12): only VERIFICATION-purpose tokens may verify a
    // channel; a LOGIN OTP can never satisfy account verification.
    const tokenRecord = await this.prisma.verificationToken.findFirst({
      where: {
        identifier: phone,
        channel: 'phone',
        purpose: 'VERIFICATION',
      },
      orderBy: {
        created_at: 'desc',
      },
    });

    if (!tokenRecord) {
      await this.rateLimitService.recordOtpFailure(phone);
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_OTP',
        'Mã OTP không chính xác hoặc không tồn tại',
        false,
        'Vui lòng kiểm tra lại mã OTP vừa nhận qua SMS'
      );
    }

    if (tokenRecord.consumed_at !== null) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'OTP_ALREADY_CONSUMED',
        'Mã OTP này đã được sử dụng',
        false,
        'Vui lòng yêu cầu gửi mã OTP mới'
      );
    }

    if (tokenRecord.expires_at < new Date()) {
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'OTP_EXPIRED',
        'Mã OTP đã hết hạn',
        false,
        'Vui lòng yêu cầu gửi mã OTP mới'
      );
    }

    // Validate OTP match (supports both SHA-256 hashed and plaintext legacy seeds)
    const hashedOtp = this.hashSecret(rawOtp);
    const isMatch = tokenRecord.otp === rawOtp || tokenRecord.otp === hashedOtp;

    if (!isMatch) {
      const failCount = await this.rateLimitService.recordOtpFailure(phone);
      if (failCount >= 5) {
        // Invalidate token on 5th failed attempt to prevent further brute force
        await this.prisma.verificationToken.update({
          where: { id: tokenRecord.id },
          data: { consumed_at: new Date() },
        });
        throw new CanonicalApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          'OTP_MAX_ATTEMPTS_EXCEEDED',
          'Đã vượt quá 5 lần nhập sai mã OTP. Mã OTP đã bị hủy, vui lòng yêu cầu mã mới.',
          false,
          'Vui lòng yêu cầu gửi lại mã xác thực mới'
        );
      }
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_OTP',
        `Mã OTP không chính xác (còn ${5 - failCount} lần thử)`,
        false,
        'Vui lòng kiểm tra lại mã OTP vừa nhận qua SMS'
      );
    }

    const updatedUser = await this.prisma.$transaction(async (tx) => {
      // Serialize contact verification with profile edits before touching the OTP row.
      const [currentUser] = await tx.$queryRaw<{ phone: string | null; status: string }[]>`
        SELECT phone, status FROM users WHERE id = ${tokenRecord.user_id}::uuid FOR NO KEY UPDATE`;

      if (!currentUser || currentUser.status === 'disabled') {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'AUTH_ACCOUNT_DISABLED',
          'Tài khoản đã bị vô hiệu hóa.',
          false,
          'Liên hệ chủ cửa hàng hoặc CSKH Ship Dễ để biết thêm chi tiết'
        );
      }

      if (currentUser.status === 'suspended') {
        throw new CanonicalApiException(
          HttpStatus.FORBIDDEN,
          'AUTH_ACCOUNT_SUSPENDED',
          'Tài khoản đã bị tạm ngưng. Vui lòng liên hệ bộ phận hỗ trợ Ship Dễ.',
          false,
          'Liên hệ CSKH Ship Dễ để được hỗ trợ kích hoạt lại tài khoản'
        );
      }

      if (currentUser.phone !== tokenRecord.identifier) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'INVALID_OTP',
          'Mã OTP không chính xác hoặc không tồn tại',
          false,
          'Vui lòng kiểm tra lại mã OTP vừa nhận qua SMS'
        );
      }

      const verifiedAt = new Date();
      const claimed = await tx.verificationToken.updateMany({
        where: {
          id: tokenRecord.id,
          user_id: tokenRecord.user_id,
          identifier: tokenRecord.identifier,
          channel: 'phone',
          purpose: 'VERIFICATION',
          consumed_at: null,
          expires_at: { gte: verifiedAt },
        },
        data: { consumed_at: verifiedAt },
      });
      if (claimed.count !== 1) {
        if (tokenRecord.expires_at < verifiedAt) {
          throw new CanonicalApiException(
            HttpStatus.GONE,
            'OTP_EXPIRED',
            'Mã OTP đã hết hạn',
            false,
            'Vui lòng yêu cầu gửi mã OTP mới'
          );
        }
        throw new CanonicalApiException(
          HttpStatus.GONE,
          'OTP_ALREADY_CONSUMED',
          'Mã OTP này đã được sử dụng',
          false,
          'Vui lòng yêu cầu gửi mã OTP mới'
        );
      }

      return tx.user.update({
        where: { id: tokenRecord.user_id },
        data: {
          phone_verified_at: verifiedAt,
          ...(currentUser.status === 'pending_verification' ? { status: 'active' } : {}),
        },
      });
    });

    await this.rateLimitService.resetOtpAttempts(phone);
    await this.logAudit({
      merchantId: updatedUser.merchant_id,
      userId: updatedUser.id,
      actor: `user:${updatedUser.id}`,
      action: 'AUTH_VERIFY_PHONE_SUCCESS',
      resource: `user:${updatedUser.id}`,
      correlationId,
    });

    return {
      data: {
        user_id: updatedUser.id,
        merchant_id: updatedUser.merchant_id,
        status:
          updatedUser.status === 'active' ? ('ACTIVE' as const) : ('PENDING_VERIFICATION' as const),
        channel: 'phone' as const,
        verified: true,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * Resend Verification Code with Anti-Enumeration and Channel Validation (BR-AUTH-08)
   */
  async resendVerification(dto: ResendVerificationDto, clientIp: string, correlationId: string) {
    if (!dto.identifier || !dto.channel) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Thông tin người nhận và kênh xác thực không được để trống',
        false
      );
    }

    const identifier = dto.identifier.trim();
    const channel = dto.channel;

    this.assertVerificationDeliveryAvailable();

    // Resend Rate Limiting (BR-AUTH-08: 60s cooldown and 5/hour cap)
    const rateCheck = await this.rateLimitService.checkResendLimit(identifier, channel);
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

    // Find pending user matching identifier and requested channel
    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          ...(channel === 'email' ? [{ email: identifier.toLowerCase() }] : []),
          ...(channel === 'phone' ? [{ phone: identifier }] : []),
        ],
        status: 'pending_verification',
      },
    });

    if (!user) {
      // Check if user exists under the other channel (channel mismatch)
      const userOtherChannel = await this.prisma.user.findFirst({
        where: {
          OR: [{ email: identifier.toLowerCase() }, { phone: identifier }],
          status: 'pending_verification',
        },
      });

      if (userOtherChannel) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'CHANNEL_MISMATCH',
          `Kênh xác thực '${channel}' không khớp với phương thức đăng ký của tài khoản. Vui lòng chọn kênh phù hợp.`,
          false
        );
      }

      // If user does not exist at all: apply cooldown to prevent spam, and return generic 200 to prevent account enumeration
      await this.rateLimitService.recordResendAttempt(identifier, channel, 60);
      return {
        data: {
          status: 'SENT' as const,
          channel,
          cooldown_seconds: 60,
        },
        meta: {
          correlation_id: correlationId,
        },
      };
    }

    // Record resend attempt (cooldown + hourly counter)
    await this.rateLimitService.recordResendAttempt(identifier, channel, 60);

    const recipient = user[channel];
    const message = recipient
      ? await this.issueVerificationToken(user.id, channel, recipient)
      : undefined;
    this.dispatchVerification(message, (delivered) =>
      this.logAudit({
        merchantId: user.merchant_id,
        userId: user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_RESEND_VERIFICATION',
        resource: `user:${user.id}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { channel, delivered },
      })
    );

    return {
      data: {
        status: 'SENT' as const,
        channel,
        cooldown_seconds: 60,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * FEAT-AUTH-04: Forgot Password - Request Password Reset Token
   * Anti-enumeration: always returns 200 SENT regardless of account existence
   * Rate limited: 5 requests/hour per IP, 3 requests/hour per identifier
   */
  async forgotPassword(dto: ForgotPasswordDto, clientIp: string, correlationId: string) {
    const identifier = dto.identifier?.trim();
    if (!identifier) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Email hoặc số điện thoại không được để trống',
        false,
        undefined,
        [
          {
            field: 'identifier',
            code: 'REQUIRED',
            message: 'Vui lòng nhập email hoặc số điện thoại',
          },
        ]
      );
    }

    const isEmail = identifier.includes('@');
    const channel = dto.channel || (isEmail ? 'email' : 'phone');
    const normalizedIdentifier = isEmail
      ? identifier.toLowerCase()
      : identifier.replace(/\s+/g, '');

    if (channel === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedIdentifier)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Định dạng email không hợp lệ',
        false,
        undefined,
        [{ field: 'identifier', code: 'INVALID_FORMAT', message: 'Định dạng email không hợp lệ' }]
      );
    }
    if (channel === 'phone' && !/^(0|\+84)[3|5|7|8|9][0-9]{8}$/.test(normalizedIdentifier)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Số điện thoại không hợp lệ (định dạng Việt Nam: 0xxxxxxxxx hoặc +84xxxxxxxxx)',
        false,
        undefined,
        [{ field: 'identifier', code: 'INVALID_FORMAT', message: 'Số điện thoại không hợp lệ' }]
      );
    }

    this.assertVerificationDeliveryAvailable();
    const ipRateCheck = await this.rateLimitService.checkForgotPasswordLimit(clientIp, 'ip');
    if (!ipRateCheck.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        `Quá nhiều yêu cầu. Vui lòng thử lại sau ${ipRateCheck.retryAfterSeconds} giây.`,
        true,
        `Thử lại sau ${ipRateCheck.retryAfterSeconds} giây`,
        undefined,
        ipRateCheck.retryAfterSeconds
      );
    }

    const identifierRateCheck = await this.rateLimitService.checkForgotPasswordLimit(
      normalizedIdentifier,
      'identifier'
    );
    if (!identifierRateCheck.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        `Quá nhiều yêu cầu cho tài khoản này. Vui lòng thử lại sau ${identifierRateCheck.retryAfterSeconds} giây.`,
        true,
        `Thử lại sau ${identifierRateCheck.retryAfterSeconds} giây`,
        undefined,
        identifierRateCheck.retryAfterSeconds
      );
    }

    await this.rateLimitService.recordForgotPasswordAttempt(clientIp, normalizedIdentifier);

    const user = await this.prisma.user.findFirst({
      where:
        channel === 'email' ? { email: normalizedIdentifier } : { phone: normalizedIdentifier },
    });

    const genericResponse = {
      data: {
        status: 'SENT' as const,
        message: 'Nếu tài khoản tồn tại và đã xác thực, liên kết đặt lại mật khẩu đã được gửi.',
        channel,
      },
      meta: { correlation_id: correlationId },
    };

    const hashedIdentifierRef = this.hashIdentifierForAudit(normalizedIdentifier);

    if (!user) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_FORGOT_PASSWORD_NO_USER',
        resource: `identifier:${hashedIdentifierRef}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { identifier: hashedIdentifierRef, channel, reason: 'user_not_found' },
      });
      return genericResponse;
    }

    if (user.status !== 'active') {
      await this.logAudit({
        merchantId: user.merchant_id,
        userId: user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_FORGOT_PASSWORD_BLOCKED',
        resource: `user:${user.id}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: user.status },
      });
      return genericResponse;
    }

    const isVerified =
      channel === 'email' ? user.email_verified_at !== null : user.phone_verified_at !== null;

    if (!isVerified) {
      await this.logAudit({
        merchantId: user.merchant_id,
        userId: user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_FORGOT_PASSWORD_UNVERIFIED',
        resource: `user:${user.id}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { identifier: hashedIdentifierRef, channel, reason: 'contact_not_verified' },
      });
      return genericResponse;
    }

    const rawToken = randomBytes(32).toString('hex');
    const hashedToken = this.hashSecret(rawToken);
    const ttlSeconds = this.config?.PASSWORD_RESET_TTL_SECONDS || 3600;
    const expiresAt = new Date(Date.now() + ttlSeconds * 1000);

    await this.prisma.passwordResetToken.create({
      data: {
        user_id: user.id,
        token: hashedToken,
        channel,
        identifier: normalizedIdentifier,
        expires_at: expiresAt,
      },
    });

    const baseUrl = this.config?.FRONTEND_URL || 'http://localhost:3000';
    this.dispatchVerification(
      {
        channel,
        recipient: normalizedIdentifier,
        purpose: 'password_reset',
        link: `${baseUrl}/reset-password?token=${rawToken}`,
      },
      (delivered) =>
        this.logAudit({
          merchantId: user.merchant_id,
          userId: user.id,
          actor: this.hashIp(clientIp),
          action: delivered
            ? 'AUTH_FORGOT_PASSWORD_TOKEN_ISSUED'
            : 'AUTH_FORGOT_PASSWORD_DELIVERY_FAILED',
          resource: `user:${user.id}`,
          correlationId,
          ipAddress: this.hashIp(clientIp),
          details: { channel, delivered, expires_at: expiresAt.toISOString() },
        })
    );

    return genericResponse;
  }

  /**
   * FEAT-AUTH-04: Verify Reset Token
   * Validates token exists, not expired, not consumed
   * Returns identifier and channel for UI confirmation
   */
  async verifyResetToken(dto: VerifyResetTokenDto, clientIp: string, correlationId: string) {
    const rawToken = dto.token?.trim();
    if (!rawToken) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Token không được để trống',
        false,
        undefined,
        [{ field: 'token', code: 'REQUIRED', message: 'Token không được để trống' }]
      );
    }

    const resetLimit = await this.rateLimitService.checkResetTokenLimit(clientIp);
    if (!resetLimit.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        resetLimit.reason || 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
        true,
        `Thử lại sau ${resetLimit.retryAfterSeconds} giây`,
        undefined,
        resetLimit.retryAfterSeconds
      );
    }

    const hashedToken = this.hashSecret(rawToken);
    const tokenRecord = await this.prisma.passwordResetToken.findUnique({
      where: { token: hashedToken },
      include: { user: true },
    });

    if (!tokenRecord) {
      await this.rateLimitService.recordResetTokenFailure(clientIp);
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_TOKEN',
        'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    if (tokenRecord.user.status !== 'active') {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Tài khoản bị khóa, không thể đặt lại mật khẩu.',
        false,
        'Vui lòng liên hệ bộ phận CSKH để được hỗ trợ'
      );
    }

    if (tokenRecord.consumed_at) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'TOKEN_ALREADY_USED',
        'Liên kết đặt lại mật khẩu này đã được sử dụng',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    if (new Date() > tokenRecord.expires_at) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'TOKEN_EXPIRED',
        'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    return {
      data: {
        valid: true,
        identifier: tokenRecord.identifier,
        channel: tokenRecord.channel,
      },
      meta: { correlation_id: correlationId },
    };
  }

  /**
   * FEAT-AUTH-04: Reset Password with Token
   * Validates token, updates password, consumes token, revokes all sessions
   */
  async resetPassword(dto: ResetPasswordDto, clientIp: string, correlationId: string) {
    const fields: CanonicalFieldError[] = [];
    const rawToken = dto.token?.trim();
    const password = dto.password;
    const passwordConfirm = dto.password_confirm;

    if (!rawToken) {
      fields.push({ field: 'token', code: 'REQUIRED', message: 'Token không được để trống' });
    }
    if (!password) {
      fields.push({
        field: 'password',
        code: 'REQUIRED',
        message: 'Mật khẩu mới không được để trống',
      });
    }
    if (!passwordConfirm) {
      fields.push({
        field: 'password_confirm',
        code: 'REQUIRED',
        message: 'Xác nhận mật khẩu không được để trống',
      });
    }
    if (password && password !== passwordConfirm) {
      fields.push({
        field: 'password_confirm',
        code: 'MISMATCH',
        message: 'Mật khẩu xác nhận không khớp',
      });
    }
    if (password && password.length < 8) {
      fields.push({
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Mật khẩu phải có ít nhất 8 ký tự',
      });
    }
    if (password && !/[A-Z]/.test(password)) {
      fields.push({
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Mật khẩu phải chứa ít nhất 1 chữ hoa',
      });
    }
    if (password && !/[a-z]/.test(password)) {
      fields.push({
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Mật khẩu phải chứa ít nhất 1 chữ thường',
      });
    }
    if (password && !/[0-9]/.test(password)) {
      fields.push({
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Mật khẩu phải chứa ít nhất 1 số',
      });
    }
    if (password && !/[!@#$%^&*()_+\-=\[\]{};':"\\|,.<>\/?]/.test(password)) {
      fields.push({
        field: 'password',
        code: 'WEAK_PASSWORD',
        message: 'Mật khẩu phải chứa ít nhất 1 ký tự đặc biệt',
      });
    }

    if (fields.length > 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu không hợp lệ',
        false,
        undefined,
        fields
      );
    }

    const hashedToken = this.hashSecret(rawToken!);

    const resetLimit = await this.rateLimitService.checkResetTokenLimit(clientIp);
    if (!resetLimit.allowed) {
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        resetLimit.reason || 'Quá nhiều yêu cầu. Vui lòng thử lại sau.',
        true,
        `Thử lại sau ${resetLimit.retryAfterSeconds} giây`,
        undefined,
        resetLimit.retryAfterSeconds
      );
    }

    const tokenRecord = await this.prisma.passwordResetToken.findUnique({
      where: { token: hashedToken },
      include: { user: true },
    });

    if (!tokenRecord) {
      await this.rateLimitService.recordResetTokenFailure(clientIp);
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_TOKEN',
        'Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    if (tokenRecord.user.status !== 'active') {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Tài khoản bị khóa, không thể đặt lại mật khẩu.',
        false,
        'Vui lòng liên hệ bộ phận CSKH để được hỗ trợ'
      );
    }

    if (tokenRecord.consumed_at) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'TOKEN_ALREADY_USED',
        'Liên kết đặt lại mật khẩu này đã được sử dụng',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    if (new Date() > tokenRecord.expires_at) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'TOKEN_EXPIRED',
        'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
        false,
        'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
      );
    }

    const newPasswordHash = await hashPassword(password!);

    await this.prisma.$transaction(async (tx) => {
      const resetUser = await tx.user.update({
        where: { id: tokenRecord.user_id },
        data: { password_hash: newPasswordHash, updated_at: new Date() },
        select: { merchant_id: true },
      });

      const { count } = await tx.passwordResetToken.updateMany({
        where: { id: tokenRecord.id, consumed_at: null },
        data: { consumed_at: new Date() },
      });

      if (count === 0) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'TOKEN_ALREADY_USED',
          'Liên kết đặt lại mật khẩu này đã được sử dụng',
          false,
          'Vui lòng yêu cầu liên kết đặt lại mật khẩu mới'
        );
      }

      await tx.mfaChallenge.updateMany({
        where: {
          user_id: tokenRecord.user_id,
          merchant_id: resetUser.merchant_id,
          purpose: PASSWORD_MFA_PURPOSE,
          consumed_at: null,
          invalidated_at: null,
        },
        data: { invalidated_at: new Date() },
      });
      await tx.deviceSession.updateMany({
        where: { user_id: tokenRecord.user_id, status: 'ACTIVE' },
        data: {
          status: 'REVOKED',
          is_revoked: true,
          revoked_at: new Date(),
          revoked_by: tokenRecord.user_id,
          revoke_reason: 'Password reset',
        },
      });

      // FEAT-COM-09 D1: live EVT-COM-09-01 (password_reset) committed atomically
      if (tokenRecord.user.merchant_id && tx.outboxEvent?.upsert) {
        const fingerprint = `${tokenRecord.user_id}:password_reset:${tokenRecord.id}`;
        const outboxKey = buildNotificationOutboxKey({
          merchantId: tokenRecord.user.merchant_id,
          eventType: NotificationEventType.EVT_COM_09_01,
          sourceFingerprint: fingerprint,
        });
        await tx.outboxEvent.upsert({
          where: { idempotency_key: outboxKey },
          create: {
            event_type: NOTIFICATION_EVENT,
            payload: {
              schema_version: 1,
              event: NotificationEventType.EVT_COM_09_01,
              occurred_at: new Date().toISOString(),
              merchant_id: tokenRecord.user.merchant_id,
              is_resolution: false,
              source: {
                type: 'password_reset',
                id: tokenRecord.id,
                branch_id: null,
                warehouse_id: null,
                carrier_account_id: null,
              },
              payload: {
                affected_user_id: tokenRecord.user_id,
                change_kind: 'password_reset',
              },
            },
            correlation_id: normalizeCorrelationId(correlationId),
            idempotency_key: outboxKey,
            status: OutboxStatusEnum.PENDING,
          },
          update: {},
        });
      }
    });

    await this.logAudit({
      merchantId: tokenRecord.user.merchant_id,
      userId: tokenRecord.user_id,
      actor: this.hashIp(clientIp),
      action: 'AUTH_PASSWORD_RESET_TOKEN_CONSUMED',
      resource: `user:${tokenRecord.user_id}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
      details: { channel: tokenRecord.channel },
    });

    await this.logAudit({
      merchantId: tokenRecord.user.merchant_id,
      userId: tokenRecord.user_id,
      actor: this.hashIp(clientIp),
      action: 'AUTH_PASSWORD_CHANGED',
      resource: `user:${tokenRecord.user_id}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
    });

    await this.logAudit({
      merchantId: tokenRecord.user.merchant_id,
      userId: tokenRecord.user_id,
      actor: this.hashIp(clientIp),
      action: 'AUTH_PASSWORD_RESET_SESSIONS_REVOKED',
      resource: `user:${tokenRecord.user_id}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
      details: { sessions_revoked: true },
    });

    return {
      data: {
        message: 'Mật khẩu đã được đặt lại thành công. Tất cả phiên đăng nhập khác đã bị thu hồi.',
      },
      meta: { correlation_id: correlationId },
    };
  }

  /**

   * Request a login OTP (FEAT-AUTH-03 / SCR-AUTH-01 "if configured" / BR-AUTH-12).
   * Gated by AUTH_LOGIN_OTP_ENABLED; generic OTP_SENT response (CD-4..5, CD-7).
   */
  async requestLoginOtp(dto: LoginOtpRequestDto, clientIp: string, correlationId: string) {
    if (this.config && !this.config.AUTH_LOGIN_OTP_ENABLED) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'AUTH_OTP_LOGIN_DISABLED',
        'Đăng nhập bằng mã OTP chưa được bật cho hệ thống.',
        false,
        'Vui lòng đăng nhập bằng mật khẩu'
      );
    }

    if (!dto.identifier || dto.identifier.trim().length === 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Email hoặc số điện thoại không được để trống',
        false,
        undefined,
        [
          {
            field: 'identifier',
            code: 'REQUIRED',
            message: 'Email hoặc số điện thoại không được để trống',
          },
        ]
      );
    }

    const normalized = this.normalizeIdentifier(dto.identifier);
    if (!normalized) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Định dạng email hoặc số điện thoại không hợp lệ',
        false,
        undefined,
        [
          {
            field: 'identifier',
            code: 'INVALID_FORMAT',
            message: 'Email hoặc số điện thoại không đúng định dạng Việt Nam',
          },
        ]
      );
    }

    this.assertVerificationDeliveryAvailable();

    // BR-AUTH-12 limits: IP max 10/hour; identifier 60s cooldown + max 5/hour (recorded upfront)
    await this.rateLimitService.prepareLoginRateLimits();
    const ipCheck = await this.rateLimitService.checkLoginOtpIpLimit(clientIp);
    if (!ipCheck.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_RATE_LIMITED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { scope: 'ip' },
      });
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        ipCheck.reason || 'Quá nhiều yêu cầu mã OTP. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${ipCheck.retryAfterSeconds || 3600} giây trước khi thử lại`,
        undefined,
        ipCheck.retryAfterSeconds
      );
    }
    const idCheck = await this.rateLimitService.checkLoginOtpRequestLimit(normalized.stored);
    if (!idCheck.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_RATE_LIMITED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { scope: 'identifier' },
      });
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        idCheck.reason || 'Quá nhiều yêu cầu mã OTP cho tài khoản này.',
        true,
        `Vui lòng chờ ${idCheck.retryAfterSeconds || 60} giây trước khi thử lại`,
        undefined,
        idCheck.retryAfterSeconds
      );
    }
    await this.rateLimitService.recordLoginOtpIpAttempt(clientIp);
    await this.rateLimitService.recordLoginOtpRequest(normalized.stored, 60);

    const channel: 'email' | 'phone' = normalized.email ? 'email' : 'phone';
    const user = await this.prisma.user.findFirst({
      where: normalized.email ? { email: normalized.email } : { phone: normalized.phone },
    });

    const genericResponse = {
      data: {
        status: 'OTP_SENT' as const,
        channel,
        recipient_masked: this.maskIdentifier(normalized.stored),
        cooldown_seconds: 60,
        expires_in_seconds: 300,
        message: 'Nếu tài khoản tồn tại, mã OTP đăng nhập đã được gửi đến bạn.',
      },
      meta: {
        correlation_id: correlationId,
      },
    };

    // Verified-channel-only delivery (CD-5): unknown identifier or unverified channel
    // receives the identical generic response with no delivery.
    const channelVerified =
      !!user &&
      ((channel === 'email' && !!user.email_verified_at) ||
        (channel === 'phone' && !!user.phone_verified_at));

    if (!user || !channelVerified) {
      await this.logAudit({
        merchantId: user?.merchant_id,
        userId: user?.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_REQUESTED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: {
          delivered: false,
          reason: user ? 'channel_unverified' : 'unknown_identifier',
        },
      });
      return genericResponse;
    }

    const rawOtp = randomInt(100000, 1000000).toString();
    const hashedOtp = this.hashSecret(rawOtp);
    const tokenValue = this.hashSecret(randomBytes(32).toString('hex'));

    await this.prisma.verificationToken.create({
      data: {
        user_id: user.id,
        token: tokenValue,
        channel,
        identifier: normalized.stored,
        otp: hashedOtp,
        purpose: 'LOGIN',
        expires_at: new Date(Date.now() + 5 * 60 * 1000),
      },
    });

    const alternate =
      channel === 'email'
        ? user.phone_verified_at && user.phone
        : user.email_verified_at && user.email;
    this.dispatchVerification(
      {
        channel,
        recipient: normalized.stored,
        purpose: 'login_otp',
        otp: rawOtp,
      },
      (delivered) =>
        this.logAudit({
          merchantId: user.merchant_id,
          userId: user.id,
          actor: this.hashIp(clientIp),
          action: 'AUTH_LOGIN_OTP_REQUESTED',
          resource: `user:${user.id}`,
          correlationId,
          ipAddress: this.hashIp(clientIp),
          details: { delivered, channel },
        }),
      alternate || undefined
    );

    return genericResponse;
  }

  /**
   * Prior P1 #19: with no real email/SMS provider, flows that must deliver a code or link fail with
   * 503 VERIFICATION_UNAVAILABLE before any account lookup, so the answer is the same whether or not
   * the account exists (no enumeration through the outage).
   */
  private assertVerificationDeliveryAvailable(): void {
    if ((this.deliveryAdapter as { available?: boolean } | undefined)?.available === false) {
      throw new CanonicalApiException(
        HttpStatus.SERVICE_UNAVAILABLE,
        'VERIFICATION_UNAVAILABLE',
        'Chưa gửi được mã xác thực. Vui lòng thử lại sau.',
        true
      );
    }
  }

  private maskIdentifier(identifier: string): string {
    if (identifier.includes('@')) {
      const [local, domain] = identifier.split('@');
      const visible = local.slice(0, 1);
      return `${visible}${'*'.repeat(Math.max(3, local.length - 1))}@${domain}`;
    }
    if (identifier.length <= 4) return '*'.repeat(identifier.length);
    return `${identifier.slice(0, 4)}${'*'.repeat(Math.max(3, identifier.length - 8))}${identifier.slice(-4)}`;
  }

  /**
   * Verify a login OTP and issue a session (FEAT-AUTH-03 / SCR-AUTH-01 / BR-AUTH-12).
   * Error semantics follow FEAT-AUTH-01: OTP_ALREADY_CONSUMED / OTP_EXPIRED (410),
   * INVALID_OTP (400), OTP_MAX_ATTEMPTS_EXCEEDED (429). Status is re-checked at verify.
   */
  async verifyLoginOtp(dto: LoginOtpVerifyDto, clientIp: string, correlationId: string) {
    if (this.config && !this.config.AUTH_LOGIN_OTP_ENABLED) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'AUTH_OTP_LOGIN_DISABLED',
        'Đăng nhập bằng mã OTP chưa được bật cho hệ thống.',
        false,
        'Vui lòng đăng nhập bằng mật khẩu'
      );
    }

    const fields: CanonicalFieldError[] = [];
    if (!dto.identifier || dto.identifier.trim().length === 0) {
      fields.push({
        field: 'identifier',
        code: 'REQUIRED',
        message: 'Email hoặc số điện thoại không được để trống',
      });
    }
    if (!dto.otp || dto.otp.trim().length === 0) {
      fields.push({ field: 'otp', code: 'REQUIRED', message: 'Mã OTP không được để trống' });
    }
    if (fields.length > 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Thông tin xác thực OTP không hợp lệ',
        false,
        'Vui lòng kiểm tra lại thông tin',
        fields
      );
    }

    const normalized = this.normalizeIdentifier(dto.identifier);
    if (!normalized) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Định dạng email hoặc số điện thoại không hợp lệ',
        false,
        undefined,
        [
          {
            field: 'identifier',
            code: 'INVALID_FORMAT',
            message: 'Email hoặc số điện thoại không đúng định dạng Việt Nam',
          },
        ]
      );
    }
    const channel: 'email' | 'phone' = normalized.email ? 'email' : 'phone';

    await this.rateLimitService.prepareLoginRateLimits();
    const otpLimit = await this.rateLimitService.checkOtpAttemptLimit(normalized.stored);
    if (!otpLimit.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_RATE_LIMITED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { scope: 'otp_attempts' },
      });
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        otpLimit.reason || 'Quá nhiều lần thử mã OTP. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${otpLimit.retryAfterSeconds || 900} giây trước khi thử lại`,
        undefined,
        otpLimit.retryAfterSeconds
      );
    }

    const tokenRecord = await this.prisma.verificationToken.findFirst({
      where: { identifier: normalized.stored, channel, purpose: 'LOGIN' },
      orderBy: { created_at: 'desc' },
      include: { user: true },
    });

    if (!tokenRecord) {
      await this.rateLimitService.recordOtpFailure(normalized.stored);
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_FAILED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: 'unknown_or_invalid' },
      });
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_OTP',
        'Mã OTP không chính xác hoặc không tồn tại',
        false,
        'Vui lòng kiểm tra lại mã OTP hoặc yêu cầu gửi mã mới'
      );
    }

    if (tokenRecord.consumed_at) {
      await this.logAudit({
        merchantId: tokenRecord.user.merchant_id,
        userId: tokenRecord.user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_FAILED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: 'already_consumed' },
      });
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'OTP_ALREADY_CONSUMED',
        'Mã OTP đã được sử dụng',
        false,
        'Vui lòng yêu cầu gửi mã OTP mới nếu bạn chưa đăng nhập thành công'
      );
    }

    if (tokenRecord.expires_at.getTime() <= Date.now()) {
      await this.logAudit({
        merchantId: tokenRecord.user.merchant_id,
        userId: tokenRecord.user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_FAILED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: 'expired' },
      });
      throw new CanonicalApiException(
        HttpStatus.GONE,
        'OTP_EXPIRED',
        'Mã OTP đã hết hạn',
        false,
        'Vui lòng yêu cầu gửi mã OTP mới'
      );
    }

    const hashedOtp = this.hashSecret(dto.otp.trim());
    if (tokenRecord.otp !== hashedOtp) {
      const failCount = await this.rateLimitService.recordOtpFailure(normalized.stored);
      if (failCount >= OTP_MAX_VERIFY_ATTEMPTS) {
        await this.prisma.verificationToken.update({
          where: { id: tokenRecord.id },
          data: { consumed_at: new Date() },
        });
        await this.logAudit({
          merchantId: tokenRecord.user.merchant_id,
          userId: tokenRecord.user.id,
          actor: this.hashIp(clientIp),
          action: 'AUTH_LOGIN_OTP_FAILED',
          resource: 'auth/login',
          correlationId,
          ipAddress: this.hashIp(clientIp),
          details: { reason: 'max_attempts_exceeded' },
        });
        throw new CanonicalApiException(
          HttpStatus.TOO_MANY_REQUESTS,
          'OTP_MAX_ATTEMPTS_EXCEEDED',
          'Bạn đã nhập sai mã OTP quá số lần cho phép',
          false,
          'Vui lòng yêu cầu gửi mã OTP mới'
        );
      }
      await this.logAudit({
        merchantId: tokenRecord.user.merchant_id,
        userId: tokenRecord.user.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_OTP_FAILED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: 'invalid_otp' },
      });
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'INVALID_OTP',
        'Mã OTP không chính xác',
        false,
        `Vui lòng kiểm tra lại mã OTP (còn ${OTP_MAX_VERIFY_ATTEMPTS - failCount} lần thử)`
      );
    }

    // Atomic consume before any session issuance; blocked statuses consume the OTP
    // because channel possession was proven, but no session is created (CD-6).
    await this.prisma.verificationToken.update({
      where: { id: tokenRecord.id },
      data: { consumed_at: new Date() },
    });

    await this.assertStatusAllowsLogin(tokenRecord.user, clientIp, correlationId);

    await this.rateLimitService.resetOtpAttempts(normalized.stored);

    return this.completePrimaryLogin(
      tokenRecord.user,
      { method: 'OTP' },
      false,
      clientIp,
      correlationId
    );
  }

  /**
   * Password login (FEAT-AUTH-03 / UC-AUTH-01 / BR-AUTH-11..13).
   * Identical `INVALID_CREDENTIALS` response for unknown identifier and wrong password (CD-7).
   */
  async login(dto: LoginDto, clientIp: string, correlationId: string) {
    const fields: CanonicalFieldError[] = [];
    if (!dto.identifier || dto.identifier.trim().length === 0) {
      fields.push({
        field: 'identifier',
        code: 'REQUIRED',
        message: 'Email hoặc số điện thoại không được để trống',
      });
    }
    if (!dto.password) {
      fields.push({ field: 'password', code: 'REQUIRED', message: 'Mật khẩu không được để trống' });
    }
    if (fields.length > 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Thông tin đăng nhập không hợp lệ',
        false,
        'Vui lòng kiểm tra lại thông tin đăng nhập',
        fields
      );
    }

    const normalized = this.normalizeIdentifier(dto.identifier);
    if (!normalized) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Định dạng email hoặc số điện thoại không hợp lệ',
        false,
        undefined,
        [
          {
            field: 'identifier',
            code: 'INVALID_FORMAT',
            message: 'Email hoặc số điện thoại không đúng định dạng Việt Nam',
          },
        ]
      );
    }

    // BR-AUTH-11: IP gate (max 10 attempts / 15 minutes), recorded upfront
    await this.rateLimitService.prepareLoginRateLimits();
    const ipCheck = await this.rateLimitService.checkLoginIpLimit(clientIp);
    if (!ipCheck.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_RATE_LIMITED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { scope: 'ip' },
      });
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        ipCheck.reason || 'Quá nhiều lần thử đăng nhập. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${ipCheck.retryAfterSeconds || 900} giây trước khi thử lại`,
        undefined,
        ipCheck.retryAfterSeconds
      );
    }
    await this.rateLimitService.recordLoginIpAttempt(clientIp);

    // BR-AUTH-11: identifier failure gate (max 5 failures / 15 minutes)
    const identifierCheck = await this.rateLimitService.checkLoginIdentifierFailureLimit(
      normalized.stored
    );
    if (!identifierCheck.allowed) {
      await this.logAudit({
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_RATE_LIMITED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { scope: 'identifier' },
      });
      throw new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        identifierCheck.reason || 'Quá nhiều lần đăng nhập thất bại. Vui lòng thử lại sau.',
        true,
        `Vui lòng chờ ${identifierCheck.retryAfterSeconds || 900} giây trước khi thử lại`,
        undefined,
        identifierCheck.retryAfterSeconds
      );
    }

    const user = await this.prisma.user.findFirst({
      where: {
        OR: [
          ...(normalized.email ? [{ email: normalized.email }] : []),
          ...(normalized.phone ? [{ phone: normalized.phone }] : []),
        ],
      },
    });

    const passwordMatches = user
      ? await verifyPassword(dto.password, user.password_hash).catch(() => false)
      : false;

    if (!user || !passwordMatches) {
      await this.rateLimitService.recordLoginIdentifierFailure(normalized.stored);
      await this.logAudit({
        merchantId: user?.merchant_id,
        userId: user?.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_LOGIN_FAILED',
        resource: 'auth/login',
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { reason: 'invalid_credentials' },
      });
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Email/số điện thoại hoặc mật khẩu không chính xác',
        false,
        'Vui lòng thử lại hoặc đặt lại mật khẩu nếu bạn đã quên'
      );
    }

    await this.assertStatusAllowsLogin(user, clientIp, correlationId);

    // Success resets the identifier failure counter only (the IP counter is not reset, CD-9)
    await this.rateLimitService.resetLoginIdentifierFailures(normalized.stored);

    return this.completePrimaryLogin(
      user,
      { method: 'PASSWORD', verifiedHash: user.password_hash },
      dto.remember_device === true,
      clientIp,
      correlationId
    );
  }

  private async lockLoginMerchant(tx: Prisma.TransactionClient, merchantId: string | null) {
    if (merchantId === null) return null;
    const [merchant] = await tx.$queryRaw<LoginMerchant[]>`
      SELECT id, name, code, status, lifecycle_state, created_at FROM merchants
      WHERE id = ${merchantId}::uuid FOR SHARE`;
    return merchant ?? null;
  }

  /**

   * BR-AUTH-03 / BR-AUTH-10: resolve duplicate / pending account conflicts
   */
  private async resolveExistingAccountConflict(
    existingUsers: Array<{
      id: string;
      merchant_id: string | null;
      email: string | null;
      phone: string | null;
      status: string;
      email_verified_at: Date | null;
      phone_verified_at: Date | null;
    }>,
    email: string | undefined,
    phone: string | undefined,
    clientIp: string,
    correlationId: string
  ): Promise<{ data: Record<string, unknown>; meta: Record<string, unknown> } | null> {
    if (existingUsers.length === 0) return null;

    const pendingAccount = existingUsers.length === 1 ? existingUsers[0] : undefined;
    if (
      pendingAccount?.status === 'pending_verification' &&
      pendingAccount.email_verified_at === null &&
      pendingAccount.phone_verified_at === null &&
      (!email || pendingAccount.email === email) &&
      (!phone || pendingAccount.phone === phone)
    ) {
      const messages = await this.issueRegistrationTokens(pendingAccount.id, email, phone);

      await this.logAudit({
        merchantId: pendingAccount.merchant_id,
        userId: pendingAccount.id,
        actor: this.hashIp(clientIp),
        action: 'AUTH_REGISTER_PENDING_RETRY',
        resource: `user:${pendingAccount.id}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
      });
      this.dispatchRegistration(pendingAccount, messages, correlationId);
    } else {
      for (const account of existingUsers) {
        await this.logAudit({
          merchantId: account.merchant_id,
          userId: account.id,
          actor: this.hashIp(clientIp),
          action: 'AUTH_REGISTER_EXISTING_ACCOUNT',
          resource: `user:${account.id}`,
          correlationId,
          ipAddress: this.hashIp(clientIp),
        });
      }
      for (const account of existingUsers) {
        if (account.status === 'pending_verification') continue;
        const link = `${(this.config?.FRONTEND_URL ?? '').replace(/\/$/, '')}/forgot-password`;
        const messages: VerificationMessage[] = [];
        if (email && account.email === email)
          messages.push({ channel: 'email', recipient: email, purpose: 'account_exists', link });
        if (phone && account.phone === phone)
          messages.push({ channel: 'phone', recipient: phone, purpose: 'account_exists', link });
        this.dispatchRegistration(account, messages, correlationId);
      }
    }

    return this.registrationAccepted(email, phone, correlationId);
  }

  private dispatchRegistration(
    user: { id: string; merchant_id: string | null },
    messages: VerificationMessage[],
    correlationId: string
  ): void {
    for (const message of messages) {
      this.dispatchVerification(message, (delivered) =>
        this.logAudit({
          merchantId: user.merchant_id,
          userId: user.id,
          actor: 'system',
          action: 'AUTH_REGISTER_DELIVERY',
          resource: `user:${user.id}`,
          correlationId,
          details: {
            channel: message.channel,
            purpose: message.purpose ?? 'account_verification',
            delivered,
          },
        })
      );
    }
  }

  // Token persistence and rate limits finish in the request. Provider I/O and its outcome audit
  // start on the next event-loop turn so a slow provider cannot delay the generic reply.
  private dispatchVerification(
    message: VerificationMessage | undefined,
    record: (delivered: boolean) => Promise<void>,
    verifiedAlternateRecipient?: string
  ): void {
    setImmediate(() => {
      const result = message
        ? this.deliverAndReport(message, verifiedAlternateRecipient)
        : Promise.resolve(false);
      void result.then(record).catch((error: unknown) => {
        console.error(
          formatStructuredLog({
            level: 'error',
            service: 'api',
            message: 'Verification delivery audit failed',
            metadata: { error: error instanceof Error ? error.constructor.name : typeof error },
          })
        );
      });
    });
  }

  /**
   * FEAT-COM-10: sends through the adapter and reports whether the provider accepted the message.
   * A `{ success: false }` result or a thrown provider error is logged (error class only, never the
   * recipient or secret) and returned as `false`, so callers can record it without changing replies.
   */
  private async deliverAndReport(
    message: Omit<VerificationMessage, 'sentAt'>,
    verifiedAlternateRecipient?: string
  ): Promise<boolean> {
    if (!this.deliveryAdapter) return false;
    let error = 'DeliveryNotAccepted';
    try {
      const result = await this.deliveryAdapter.sendVerification(
        message,
        verifiedAlternateRecipient
      );
      if (result?.success === true) return true;
    } catch (thrown) {
      error = thrown instanceof Error ? thrown.constructor.name : typeof thrown;
    }
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Verification delivery failed',
        metadata: {
          channel: message.channel,
          purpose: message.purpose ?? 'account_verification',
          error,
        },
      })
    );
    return false;
  }

  /**
   * Distinct, spec-mandated 403 outcomes for non-active statuses (BR-AUTH-13 / CD-6).
   * Every blocked attempt is audited without credentials.
   */
  private async assertStatusAllowsLogin(
    user: { id: string; merchant_id: string | null; status: string },
    clientIp: string,
    correlationId: string
  ): Promise<void> {
    if (user.status === 'active') return;

    const blockedByStatus: Record<string, { code: string; message: string; next_action: string }> =
      {
        pending_verification: {
          code: 'AUTH_PENDING_VERIFICATION',
          message:
            'Tài khoản chưa được xác thực. Vui lòng xác thực qua liên kết email hoặc mã OTP đã gửi.',
          next_action: 'Mở liên kết xác thực trong email hoặc yêu cầu gửi lại mã xác thực',
        },
        suspended: {
          code: 'AUTH_ACCOUNT_SUSPENDED',
          message: 'Tài khoản đã bị tạm ngưng. Vui lòng liên hệ bộ phận hỗ trợ Ship Dễ.',
          next_action: 'Liên hệ CSKH Ship Dễ để được hỗ trợ kích hoạt lại tài khoản',
        },
        disabled: {
          code: 'AUTH_ACCOUNT_DISABLED',
          message: 'Tài khoản đã bị vô hiệu hóa.',
          next_action: 'Liên hệ chủ cửa hàng hoặc CSKH Ship Dễ để biết thêm chi tiết',
        },
        invited: {
          code: 'AUTH_INVITATION_PENDING',
          message: 'Lời mời tham gia cửa hàng chưa được chấp nhận.',
          next_action: 'Làm theo hướng dẫn trong lời mời để kích hoạt tài khoản',
        },
      };

    const blocked = blockedByStatus[user.status];
    if (!blocked) return;

    await this.logAudit({
      merchantId: user.merchant_id,
      userId: user.id,
      actor: `user:${user.id}`,
      action: 'AUTH_LOGIN_BLOCKED_STATUS',
      resource: `user:${user.id}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
      details: { status: user.status },
    });

    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      blocked.code,
      blocked.message,
      false,
      blocked.next_action
    );
  }

  /**
   * Normalizes a login identifier to its canonical stored form.
   * Email is lowercased; Vietnamese phone accepts 0/+84/84 prefixes and stores the 0-prefixed form.
   */
  private normalizeIdentifier(raw: string): {
    email?: string;
    phone?: string;
    stored: string;
  } | null {
    const trimmed = raw.trim();
    if (trimmed.includes('@')) {
      const email = trimmed.toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
      return { email, stored: email };
    }

    const digits = trimmed.replace(/[\s.\-()]/g, '');
    let phone: string;
    if (digits.startsWith('+84')) {
      phone = `0${digits.slice(3)}`;
    } else if (digits.startsWith('84') && digits.length === 11) {
      phone = `0${digits.slice(2)}`;
    } else {
      phone = digits;
    }
    if (!/^0[3|5|7|8|9][0-9]{8}$/.test(phone)) return null;
    return { phone, stored: phone };
  }

  private async completePrimaryLogin(
    user: LoginSessionUser,
    primary: LoginPrimary,
    rememberDevice: boolean,
    clientIp: string,
    correlationId: string
  ) {
    // Every branch (MFA challenge, MFA setup token, session) is decided under the shop lock so a
    // CLOSED shop refuses a non-owner before any MFA step (FEAT-ADM-05 AC-ADM-05-04).
    return this.prisma.$transaction(async (tx) => {
      // Shop lifecycle (FEAT-ADM-05) and shop MFA policy (FEAT-ADM-07) writes serialize on the
      // shop row, so it is locked FOR SHARE first; the policy read re-takes the same shop lock
      // and then locks the user FOR UPDATE, which preserves the password-reset boundary until
      // the session and its audit row commit. Order is always merchant -> user.
      const merchant = await this.lockLoginMerchant(tx, user.merchant_id);
      const policy = await lockMfaEnrollmentPolicy(tx, user);
      if (
        (user.merchant_id !== null && !merchant) ||
        !policy ||
        policy.status !== user.status ||
        (primary.method === 'PASSWORD' && policy.password_hash !== primary.verifiedHash)
      ) {
        throw new CanonicalApiException(
          HttpStatus.UNAUTHORIZED,
          'INVALID_CREDENTIALS',
          'Email/số điện thoại hoặc mật khẩu không chính xác',
          false,
          'Vui lòng thử lại hoặc đặt lại mật khẩu nếu bạn đã quên'
        );
      }

      // The policy lock matched u.role = user.role under FOR UPDATE, so user.role is the locked role.
      this.assertShopAdmitsLogin(merchant, user.role);

      const activeFactor = await this.findActiveMfaFactor(user, tx);
      if (activeFactor) {
        return this.issueMfaLoginChallenge(user, activeFactor.id, correlationId, primary, tx);
      }
      // OWNER and PLATFORM_ADMIN never get a session without MFA (AC-AUTH-05-12).
      if (isMfaEnrollmentRequired(user.role, policy)) {
        this.throwMfaEnrollmentRequired(user);
      }

      return this.createLoginSessionAndResponse(
        // The locked row carries lifecycle_state for the FEAT-ADM-05 CLOSED check.
        { ...user, merchant },
        rememberDevice,
        clientIp,
        correlationId,
        primary.method === 'PASSWORD' ? 'AUTH_LOGIN_SUCCESS' : 'AUTH_LOGIN_OTP_SUCCESS',
        'PASSWORD',
        null,
        tx
      );
    });
  }

  /**
   * FEAT-ADM-05 D1: a CLOSED shop admits its owner only (read and export). Callers pass the shop
   * row they locked FOR SHARE, so a concurrent close either commits first or waits for them.
   */
  private assertShopAdmitsLogin(
    merchant: Pick<LoginMerchant, 'lifecycle_state'> | null,
    role: RoleEnum | string
  ) {
    if (merchant?.lifecycle_state === 'CLOSED' && role !== RoleEnum.OWNER) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'SHOP_CLOSED',
        'Cửa hàng đã đóng. Chỉ chủ cửa hàng còn đăng nhập được.',
        false,
        'Liên hệ chủ cửa hàng hoặc CSKH Ship Dễ'
      );
    }
  }

  /**
   * Creates the device session row, signs the access token, audits and returns the
   * canonical AUTHENTICATED response (CD-1..2).
   */
  /** Callers pass the shop row and the user role/status locked in this same transaction. */
  private async createLoginSessionAndResponse(
    user: LockedLoginSessionUser,
    rememberDevice: boolean,
    clientIp: string,
    correlationId: string,
    auditAction: 'AUTH_LOGIN_SUCCESS' | 'AUTH_LOGIN_OTP_SUCCESS' | 'AUTH_MFA_CHALLENGE_SUCCEEDED',
    authAssurance: 'PASSWORD' | 'MFA',
    mfaVerifiedAt: Date | null,
    tx: Prisma.TransactionClient
  ) {
    const ttlSeconds = this.config?.AUTH_TOKEN_TTL_SECONDS ?? 43200;
    const merchant = user.merchant;
    this.assertShopAdmitsLogin(user.merchant, user.role);

    const sessionId = randomUUID();
    const secret = resolveAccessTokenSecret(this.config?.AUTH_TOKEN_SECRET);
    const { token } = signAccessToken(
      {
        sub: user.id,
        sid: sessionId,
        mid: user.merchant_id,
        role: user.role,
        st: user.status,
        auth_assurance: authAssurance,
        mfa_verified_at: mfaVerifiedAt ? mfaVerifiedAt.toISOString() : undefined,
      },
      secret,
      ttlSeconds
    );

    const session = await tx.deviceSession.create({
      data: {
        id: sessionId,
        user_id: user.id,
        merchant_id: user.merchant_id,
        session_token_hash: createHash('sha256').update(token).digest('hex'),
        device_id: rememberDevice ? 'web-remember' : 'web-session',
        last_active_at: new Date(),
        expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
        ip_address: this.hashIp(clientIp),
        auth_assurance: authAssurance,
        mfa_verified_at: mfaVerifiedAt,
      },
    });

    await this.logAudit(
      {
        merchantId: user.merchant_id,
        userId: user.id,
        actor: `user:${user.id}`,
        action: auditAction,
        resource: `user:${user.id}`,
        correlationId,
        ipAddress: this.hashIp(clientIp),
        details: { session_id: session.id, role: user.role, auth_assurance: authAssurance },
      },
      tx
    );

    return {
      data: {
        status: 'AUTHENTICATED' as const,
        access_token: token,
        expires_in: ttlSeconds,
        user: {
          id: user.id,
          merchant_id: user.merchant_id,
          full_name: user.full_name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          status: user.status.toUpperCase(),
          email_verified_at: user.email_verified_at ? user.email_verified_at.toISOString() : null,
          phone_verified_at: user.phone_verified_at ? user.phone_verified_at.toISOString() : null,
          created_at: user.created_at.toISOString(),
          auth_assurance: authAssurance,
          mfa_verified_at: mfaVerifiedAt ? mfaVerifiedAt.toISOString() : null,
        },
        merchant: merchant
          ? {
              id: merchant.id,
              name: merchant.name,
              business_code: merchant.code,
              status: merchant.status,
              created_at: merchant.created_at.toISOString(),
            }
          : null,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  private isUniqueConstraintViolation(err: unknown): boolean {
    return typeof err === 'object' && err !== null && (err as { code?: string }).code === 'P2002';
  }

  private async issueRegistrationTokens(userId: string, email?: string, phone?: string) {
    const messages: VerificationMessage[] = [];
    if (email) messages.push(await this.issueVerificationToken(userId, 'email', email));
    if (phone) messages.push(await this.issueVerificationToken(userId, 'phone', phone));
    return messages;
  }

  private async issueVerificationToken(
    userId: string,
    channel: VerificationMessage['channel'],
    recipient: string
  ): Promise<VerificationMessage> {
    const phone = channel === 'phone';
    const token = randomBytes(phone ? 16 : 32).toString('hex');
    const otp = phone ? randomInt(100000, 1000000).toString() : undefined;
    await this.prisma.verificationToken.create({
      data: {
        user_id: userId,
        channel,
        identifier: recipient,
        token: this.hashSecret(token),
        ...(otp && { otp: this.hashSecret(otp) }),
        expires_at: new Date(Date.now() + (phone ? 15 : 24 * 60) * 60 * 1000),
      },
    });
    return { channel, recipient, token, ...(otp && { otp }) };
  }

  private generateMerchantCode(merchantName: string): string {
    const slug = merchantName
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[^a-zA-Z0-9]/g, '_')
      .toUpperCase()
      .replace(/_+/g, '_')
      .replace(/^_+|_+$/g, '')
      .substring(0, 20);
    const rand = Math.floor(1000 + Math.random() * 9000);
    return `${slug || 'SHOP'}_${rand}`;
  }

  private hashSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
  }

  private hashIdentifierForAudit(identifier: string): string {
    const key = this.config?.AUDIT_IDENTIFIER_HMAC_KEY || resolveAuditIdentifierHmacKey();
    if (!key) throw new Error('AUDIT_IDENTIFIER_HMAC_KEY is required');
    return createHmac('sha256', key).update(identifier).digest('hex').substring(0, 16);
  }

  private hashIp(ip: string): string {
    return createHash('sha256').update(ip).digest('hex').substring(0, 16);
  }

  private async logAudit(
    meta: {
      merchantId?: string | null;
      userId?: string | null;
      actor: string;
      action: string;
      resource: string;
      details?: Record<string, unknown>;
      ipAddress?: string;
      correlationId?: string;
    },
    tx?: Prisma.TransactionClient
  ): Promise<void> {
    const sanitizeCorrelation =
      meta.action.startsWith('AUTH_MFA_') || (tx && meta.action === 'AUTH_LOGIN_SUCCESS');
    const correlationId = sanitizeCorrelation
      ? mfaAuditCorrelationId(meta.correlationId)
      : meta.correlationId;
    const details = sanitizeCorrelation
      ? { ...meta.details, correlation_id: correlationId }
      : meta.details;
    const data = {
      merchant_id: meta.merchantId || null,
      user_id: meta.userId || null,
      actor: meta.actor || null,
      action: meta.action,
      entity_type: meta.resource.split(':')[0] || 'Auth',
      entity_id: meta.resource.split(':')[1] || meta.userId || 'system',
      new_value: details ? JSON.parse(JSON.stringify(details)) : null,
      ip_address: meta.ipAddress || null,
    };
    if (tx) {
      await tx.auditLog.create({ data });
      return;
    }
    console.log(
      formatStructuredLog({
        level: 'info',
        service: 'api',
        message: `AUDIT: ${meta.action} on ${meta.resource} by ${meta.actor}`,
        metadata: {
          ...meta,
          details,
          correlationId,
          timestamp: new Date().toISOString(),
        },
      })
    );

    try {
      await this.prisma.auditLog.create({ data });
    } catch (err) {
      console.error('Failed to persist audit log to database:', err);
    }
  }

  /**
   * GET /auth/mfa/status (API-AUTH-MFA-STATUS, FEAT-AUTH-05)
   */
  async getMfaStatus(
    userId: string,
    merchantId: string | null,
    role?: string,
    correlationId?: string
  ) {
    const factor = await this.prisma.mfaFactor.findFirst({
      where: { user_id: userId, status: { in: ['ACTIVE', 'PENDING', 'RESET'] } },
      orderBy: { created_at: 'desc' },
    });

    let effectiveStatus: 'NOT_ENROLLED' | 'PENDING' | 'ACTIVE' | 'RESET' = 'NOT_ENROLLED';
    if (factor) {
      if (factor.status === 'ACTIVE') {
        effectiveStatus = 'ACTIVE';
      } else if (factor.status === 'PENDING') {
        if (factor.setup_expires_at && factor.setup_expires_at < new Date()) {
          effectiveStatus = 'NOT_ENROLLED';
        } else {
          effectiveStatus = 'PENDING';
        }
      } else if (factor.status === 'RESET') {
        effectiveStatus = 'RESET';
      }
    }

    let recoveryCodesRemaining = 0;
    if (effectiveStatus === 'ACTIVE' && factor) {
      recoveryCodesRemaining = await this.prisma.mfaRecoveryCode.count({
        where: { factor_id: factor.id, consumed_at: null },
      });
    }

    // Same rule as login (FEAT-ADM-07 D6), read from the session's own user and shop.
    const user = await this.prisma.user.findFirst({
      where: { id: userId, merchant_id: merchantId ?? null },
      select: {
        mfa_enrollment_required_at: true,
        merchant: { select: { require_mfa_all_staff: true } },
      },
    });
    const isRequired = isMfaEnrollmentRequired(
      role,
      user && {
        require_mfa_all_staff: user.merchant?.require_mfa_all_staff ?? false,
        mfa_enrollment_required_at: user.mfa_enrollment_required_at,
      }
    );

    return {
      data: {
        status: effectiveStatus,
        required: isRequired,
        recovery_codes_remaining: recoveryCodesRemaining,
        mfa_verified_at: factor?.activated_at ? factor.activated_at.toISOString() : null,
      },
      meta: { correlation_id: correlationId || normalizeCorrelationId() },
    };
  }

  /** A shop user's factor carries the shop; a shopless PLATFORM_ADMIN's factor carries none. */
  private findActiveMfaFactor(
    user: { id: string; merchant_id: string | null },
    tx?: Prisma.TransactionClient
  ) {
    return (tx ?? this.prisma).mfaFactor.findFirst({
      where: { user_id: user.id, merchant_id: user.merchant_id ?? null, status: 'ACTIVE' },
      select: { id: true },
    });
  }

  /** Bounded setup-only token (10 min) that reaches MFA enrollment and nothing else (BR-SESS-01). */
  private throwMfaEnrollmentRequired(user: {
    id: string;
    merchant_id: string | null;
    role: RoleEnum | string;
    status: string;
  }): never {
    const setupTtlSeconds = 600;
    const secret = resolveAccessTokenSecret(this.config?.AUTH_TOKEN_SECRET);
    const { token: setupToken } = signAccessToken(
      {
        sub: user.id,
        sid: 'mfa-setup-session',
        mid: user.merchant_id,
        role: user.role,
        st: user.status,
        scope: 'setup',
      },
      secret,
      setupTtlSeconds
    );
    throw new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'MFA_ENROLLMENT_REQUIRED',
      user.role === RoleEnum.PLATFORM_ADMIN
        ? 'Tài khoản Quản trị viên nền tảng bắt buộc phải hoàn thành thiết lập xác thực hai yếu tố (MFA)'
        : enrollmentRequiredMessage(user.role),
      false,
      'Vui lòng hoàn thành thiết lập MFA bằng mã token được cấp',
      undefined,
      undefined,
      {
        setup_token: setupToken,
        access_token: setupToken,
        expires_in: setupTtlSeconds,
      }
    );
  }

  private async lockActiveMfaUser(
    tx: Prisma.TransactionClient,
    userId: string,
    merchantId: string | null
  ) {
    // IS NOT DISTINCT FROM also matches the shopless PLATFORM_ADMIN (merchant_id NULL).
    // The role and status come from the locked row: any later role change waits for this lock, so
    // lifecycle decisions in the same transaction never use a role read before it.
    const [locked] = await tx.$queryRaw<{ id: string; role: string; status: string }[]>`
      SELECT id, role::text AS role, status FROM users
      WHERE id = ${userId}::uuid AND merchant_id IS NOT DISTINCT FROM ${merchantId}::uuid
        AND status IN ('active', 'ACTIVE')
      FOR NO KEY UPDATE`;
    return locked ?? null;
  }

  private async issueMfaLoginChallenge(
    user: { id: string; merchant_id: string | null },
    factorId: string,
    correlationId: string,
    primary: LoginPrimary,
    existingTx?: Prisma.TransactionClient
  ) {
    const rawChallenge = 'mfa_ch_' + randomBytes(32).toString('hex');
    const challengeTtlSeconds = 300;
    const storedCorrelationId = mfaAuditCorrelationId(correlationId);
    const unavailable = new CanonicalApiException(
      HttpStatus.FORBIDDEN,
      'FORBIDDEN',
      'Phiên đăng nhập không hợp lệ. Vui lòng đăng nhập lại.'
    );
    const merchantId = user.merchant_id ?? null;
    const scope = { user_id: user.id, merchant_id: merchantId };
    const issue = async (tx: Prisma.TransactionClient) => {
      // Serialize challenge creation with suspension and reset, which invalidate under this lock.
      if (!(await this.lockActiveMfaUser(tx, user.id, merchantId))) throw unavailable;
      if (primary.method === 'PASSWORD') {
        await this.assertMfaPasswordCurrent(tx, user.id, merchantId, primary.verifiedHash);
      }
      const factor = await tx.mfaFactor.findFirst({
        where: { ...scope, id: factorId, status: 'ACTIVE' },
        select: { id: true },
      });
      if (!factor) throw unavailable;
      await tx.mfaChallenge.create({
        data: {
          ...scope,
          challenge_hash: createHash('sha256').update(rawChallenge).digest('hex'),
          login_transaction_ref: storedCorrelationId ?? randomUUID(),
          purpose: primary.method === 'PASSWORD' ? PASSWORD_MFA_PURPOSE : OTP_MFA_PURPOSE,
          expires_at: new Date(Date.now() + challengeTtlSeconds * 1000),
          correlation_id: storedCorrelationId,
        },
      });
    };
    if (existingTx) await issue(existingTx);
    else await this.prisma.$transaction(issue);

    return {
      data: {
        status: 'MFA_REQUIRED' as const,
        challenge_id: rawChallenge,
        expires_in: challengeTtlSeconds,
      },
      meta: { correlation_id: correlationId },
    };
  }

  private async assertMfaPasswordCurrent(
    tx: Prisma.TransactionClient,
    userId: string,
    merchantId: string | null,
    verifiedHash: string
  ) {
    const unchangedCredential = await tx.user.findFirst({
      where: { id: userId, merchant_id: merchantId, password_hash: verifiedHash },
      select: { id: true },
    });
    if (!unchangedCredential) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Mật khẩu xác thực không chính xác'
      );
    }
  }

  /**
   * POST /auth/mfa/setup (API-AUTH-MFA-SETUP, FEAT-AUTH-05, BR-AUTH-14, AC-AUTH-05-01)
   */
  async startMfaSetup(
    userId: string,
    merchantId: string | null,
    dto: MfaSetupDto,
    clientIp: string,
    correlationId: string
  ) {
    if (!dto.password) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mật khẩu là bắt buộc để bắt đầu thiết lập MFA',
        false,
        'Vui lòng nhập mật khẩu đăng nhập'
      );
    }

    const user = await this.prisma.user.findFirst({
      where: { id: userId, merchant_id: merchantId, status: { in: ['active', 'ACTIVE'] } },
    });
    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHENTICATED',
        'Người dùng không tồn tại'
      );
    }

    const passwordMatches = await verifyPassword(dto.password, user.password_hash).catch(
      () => false
    );
    if (!passwordMatches) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Mật khẩu xác thực không chính xác',
        false
      );
    }

    const secret = generateTotpSecret();
    const scope = { user_id: userId, merchant_id: merchantId };
    const expiresAt = await this.prisma.$transaction(async (tx) => {
      // Shop before user, as in sign-in: a setup token issued before closure cannot enroll.
      const merchant = await this.lockLoginMerchant(tx, merchantId);
      const locked =
        merchantId !== null && !merchant
          ? null
          : await this.lockActiveMfaUser(tx, userId, merchantId);
      if (!locked) {
        throw new CanonicalApiException(
          HttpStatus.UNAUTHORIZED,
          'UNAUTHENTICATED',
          'Phiên đăng nhập không hợp lệ'
        );
      }
      this.assertShopAdmitsLogin(merchant, locked.role);
      await this.assertMfaPasswordCurrent(tx, userId, merchantId, user.password_hash);
      const activeFactor = await tx.mfaFactor.findFirst({ where: { ...scope, status: 'ACTIVE' } });
      if (activeFactor) {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'MFA_ALREADY_ENABLED',
          'Tài khoản đã có phương thức xác thực hai yếu tố đang hoạt động',
          false
        );
      }
      const encryptionKey = resolveMfaEncryptionKey(this.config?.MFA_ENCRYPTION_KEY);
      const encryptedSecret = encryptMfaSecret(secret, encryptionKey);
      await tx.mfaFactor.deleteMany({ where: { ...scope, status: 'PENDING' } });
      const expiry = new Date(Date.now() + 10 * 60 * 1000);
      await tx.mfaFactor.create({
        data: {
          ...scope,
          type: 'TOTP',
          status: 'PENDING',
          secret_ciphertext: encryptedSecret,
          key_version: 1,
          setup_expires_at: expiry,
          created_by: userId,
        },
      });
      await this.logAudit(
        {
          merchantId,
          userId,
          actor: `user:${userId}`,
          action: 'AUTH_MFA_SETUP_STARTED',
          resource: `user:${userId}`,
          correlationId,
          ipAddress: this.hashIp(clientIp),
          details: { expires_at: expiry.toISOString() },
        },
        tx
      );
      return expiry;
    });

    const accountIdentifier = user.email || user.phone || user.id;
    const uri = generateProvisioningUri({
      secret,
      accountName: accountIdentifier,
      issuer: 'Ship Dễ',
    });

    return {
      data: {
        secret_key: secret,
        provisioning_uri: uri,
        expires_at: expiresAt.toISOString(),
        expires_in_seconds: 600,
      },
      meta: { correlation_id: correlationId },
    };
  }

  /**
   * POST /auth/mfa/setup/verify (API-AUTH-MFA-SETUP-VERIFY, FEAT-AUTH-05, BR-AUTH-15, AC-AUTH-05-02..04)
   */
  async verifyMfaSetup(
    userId: string,
    merchantId: string | null,
    dto: MfaSetupVerifyDto,
    clientIp: string,
    correlationId: string
  ) {
    const code = dto.code;
    if (!code || !/^\d{6}$/.test(code.trim())) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mã xác thực gồm 6 chữ số',
        false,
        undefined,
        [{ field: 'code', code: 'INVALID_FORMAT', message: 'Mã xác thực phải gồm 6 chữ số' }]
      );
    }

    const scope = { user_id: userId, merchant_id: merchantId };
    const audit = {
      merchantId,
      userId,
      actor: `user:${userId}`,
      resource: `user:${userId}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
    };
    const result = await this.prisma.$transaction(async (tx) => {
      // Reset and suspension lock the same user before touching factors or sessions.
      const merchant = await this.lockLoginMerchant(tx, merchantId);
      const locked =
        merchantId !== null && !merchant
          ? null
          : await this.lockActiveMfaUser(tx, userId, merchantId);
      if (!locked) {
        throw new CanonicalApiException(
          HttpStatus.UNAUTHORIZED,
          'UNAUTHENTICATED',
          'Phiên đăng nhập không hợp lệ'
        );
      }
      // Refuse before the pending factor is read or activated (AC-ADM-05-04).
      this.assertShopAdmitsLogin(merchant, locked.role);
      const activeCheck = await tx.mfaFactor.findFirst({
        where: { ...scope, status: 'ACTIVE' },
      });
      if (activeCheck) {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          'Tài khoản đã có phương thức xác thực MFA đang hoạt động'
        );
      }
      const factor = await tx.mfaFactor.findFirst({
        where: { ...scope, status: 'PENDING', type: 'TOTP' },
        orderBy: { created_at: 'desc' },
        include: { user: true },
      });
      // Password reset is serialized on the same user row. A reset after enrollment started
      // invalidates the pending platform factor before it can issue an MFA session.
      const resetAfterSetup =
        factor && merchantId === null
          ? await tx.passwordResetToken.findFirst({
              where: { user_id: userId, consumed_at: { gte: factor.created_at } },
              select: { id: true },
            })
          : null;
      if (!factor || resetAfterSetup) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'MFA_CHALLENGE_INVALID',
          'Không tìm thấy phiên thiết lập MFA đang chờ'
        );
      }

      const now = new Date();
      if (factor.setup_expires_at && factor.setup_expires_at <= now) {
        await this.logAudit(
          {
            ...audit,
            action: 'AUTH_MFA_SETUP_EXPIRED',
            details: { expired_at: factor.setup_expires_at.toISOString() },
          },
          tx
        );
        return {
          error: new CanonicalApiException(
            HttpStatus.GONE,
            'MFA_SETUP_EXPIRED',
            'Phiên thiết lập MFA đã hết hạn (10 phút). Vui lòng bắt đầu lại.',
            false,
            'Vui lòng bắt đầu lại thiết lập xác thực hai yếu tố'
          ),
        };
      }

      const encryptionKey = resolveMfaEncryptionKey(this.config?.MFA_ENCRYPTION_KEY);
      const secret = decryptMfaSecret(factor.secret_ciphertext, encryptionKey);
      const verified = verifyTotpCode(code, secret, factor.last_accepted_step, now.getTime());
      if (!verified.valid) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'MFA_CODE_INVALID',
          verified.error === 'STEP_REPLAYED'
            ? 'Mã xác thực đã được sử dụng. Vui lòng chờ mã mới từ ứng dụng.'
            : 'Mã xác thực không chính xác',
          false
        );
      }
      const { plaintext: recoveryCodes, hashes: recoveryHashes } = generateRecoveryCodes(10);

      const updateResult = await tx.mfaFactor.updateMany({
        where: { id: factor.id, ...scope, status: 'PENDING' },
        data: {
          status: 'ACTIVE',
          activated_at: now,
          last_accepted_step: verified.acceptedStep,
          updated_by: userId,
        },
      });

      if (updateResult.count === 0) {
        throw new CanonicalApiException(
          HttpStatus.CONFLICT,
          'CONFLICT',
          'Phiên thiết lập đã thay đổi hoặc đang được xử lý'
        );
      }

      await tx.mfaRecoveryCode.createMany({
        data: recoveryHashes.map((h) => ({
          factor_id: factor.id,
          code_hash: h,
        })),
      });

      // FEAT-COM-09 D1: live EVT-COM-09-01 (mfa_changed) committed atomically
      if (merchantId && tx.outboxEvent?.upsert) {
        const fingerprint = `${userId}:mfa_changed:${factor.id}`;
        const outboxKey = buildNotificationOutboxKey({
          merchantId,
          eventType: NotificationEventType.EVT_COM_09_01,
          sourceFingerprint: fingerprint,
        });
        await tx.outboxEvent.upsert({
          where: { idempotency_key: outboxKey },
          create: {
            event_type: NOTIFICATION_EVENT,
            payload: {
              schema_version: 1,
              event: NotificationEventType.EVT_COM_09_01,
              occurred_at: now.toISOString(),
              merchant_id: merchantId,
              is_resolution: false,
              source: {
                type: 'mfa_factor',
                id: factor.id,
                branch_id: null,
                warehouse_id: null,
                carrier_account_id: null,
              },
              payload: {
                affected_user_id: userId,
                change_kind: 'mfa_changed',
              },
            },
            correlation_id: mfaAuditCorrelationId(correlationId) ?? randomUUID(),
            idempotency_key: outboxKey,
            status: OutboxStatusEnum.PENDING,
          },
          update: {},
        });
      }
      await this.logAudit(
        {
          ...audit,
          action: 'AUTH_MFA_SETUP_COMPLETED',
          details: { factor_id: factor.id },
        },
        tx
      );
      const session = await this.createLoginSessionAndResponse(
        { ...factor.user, role: locked.role as RoleEnum, status: locked.status, merchant },
        false,
        clientIp,
        correlationId,
        'AUTH_LOGIN_SUCCESS',
        'MFA',
        now,
        tx
      );
      return { session, recoveryCodes };
    });
    if (result.error) throw result.error;
    const { session: sessionRes, recoveryCodes } = result;

    return {
      data: {
        status: 'AUTHENTICATED' as const,
        recovery_codes: recoveryCodes,
        access_token: sessionRes.data.access_token,
        expires_in: sessionRes.data.expires_in,
        user: sessionRes.data.user,
        merchant: sessionRes.data.merchant,
      },
      meta: { correlation_id: correlationId },
    };
  }

  /** POST /auth/mfa/challenge/verify (BR-AUTH-16) */
  async verifyMfaChallenge(dto: MfaChallengeVerifyDto, clientIp: string, correlationId: string) {
    if (!dto.challenge_id || !dto.code || !/^\d{6}$/.test(dto.code.trim())) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mã thử thách và mã xác thực 6 chữ số là bắt buộc'
      );
    }

    const { session } = await this.verifyMfaLogin(
      dto.challenge_id,
      { method: 'totp', code: dto.code },
      clientIp,
      correlationId
    );
    return session;
  }

  /** POST /auth/mfa/recovery/verify (BR-AUTH-16, BR-AUTH-17) */
  async verifyMfaRecovery(dto: MfaRecoveryVerifyDto, clientIp: string, correlationId: string) {
    if (!dto.challenge_id || !dto.recovery_code) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mã thử thách và mã dự phòng là bắt buộc'
      );
    }

    const { session, remainingCount } = await this.verifyMfaLogin(
      dto.challenge_id,
      { method: 'recovery', code: dto.recovery_code },
      clientIp,
      correlationId
    );
    return { ...session, data: { ...session.data, recovery_codes_remaining: remainingCount } };
  }

  private async verifyMfaLogin(
    challengeId: string,
    proof: { method: 'totp' | 'recovery'; code: string },
    clientIp: string,
    correlationId: string
  ) {
    const ipHash = this.hashIp(clientIp);
    const ipAttempt = await this.rateLimitService.reserveMfaIpAttempt(clientIp);
    const rateLimited = (retryAfterSeconds: number) =>
      new CanonicalApiException(
        HttpStatus.TOO_MANY_REQUESTS,
        'RATE_LIMITED',
        'Quá nhiều lần thử xác thực hai yếu tố.',
        true,
        'Vui lòng thử lại sau',
        undefined,
        retryAfterSeconds
      );
    if (!ipAttempt.allowed) {
      await this.logAudit({
        actor: ipHash,
        action: 'AUTH_MFA_RATE_LIMITED',
        resource: 'auth/mfa',
        correlationId,
        ipAddress: ipHash,
        details: { scope: 'ip' },
      });
      throw rateLimited(ipAttempt.retryAfterSeconds);
    }

    const unavailable = new CanonicalApiException(
      HttpStatus.GONE,
      'MFA_CHALLENGE_EXPIRED',
      'Mã thử thách xác thực đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.'
    );
    const invalidCode =
      proof.method === 'totp'
        ? new CanonicalApiException(
            HttpStatus.BAD_REQUEST,
            'MFA_CODE_INVALID',
            'Mã xác thực không chính xác'
          )
        : new CanonicalApiException(
            HttpStatus.BAD_REQUEST,
            'MFA_RECOVERY_CODE_INVALID',
            'Mã dự phòng không chính xác hoặc đã được sử dụng'
          );
    const challengeHash = createHash('sha256').update(challengeId).digest('hex');

    const result = await this.prisma.$transaction(async (tx) => {
      // The opaque capability lookup establishes the tenant and user for all subsequent queries.
      const binding = await tx.mfaChallenge.findUnique({
        where: { challenge_hash: challengeHash },
      });
      if (
        !binding ||
        (binding.purpose !== PASSWORD_MFA_PURPOSE && binding.purpose !== OTP_MFA_PURPOSE) ||
        !binding.login_transaction_ref ||
        binding.consumed_at ||
        binding.invalidated_at ||
        binding.expires_at <= new Date()
      )
        return { error: unavailable };

      const scope = { user_id: binding.user_id, merchant_id: binding.merchant_id };
      const merchant = await this.lockLoginMerchant(tx, scope.merchant_id);
      const locked =
        scope.merchant_id !== null && !merchant
          ? null
          : await this.lockActiveMfaUser(tx, scope.user_id, scope.merchant_id);
      if (!locked) return { error: unavailable };
      this.assertShopAdmitsLogin(merchant, locked.role);
      const user = await tx.user.findFirst({
        where: {
          id: scope.user_id,
          merchant_id: scope.merchant_id,
          status: { in: ['active', 'ACTIVE'] },
        },
      });
      if (!user) return { error: unavailable };

      // Match reset's factor-before-challenge order and reject a newly enrolled replacement.
      const [factor] = await tx.$queryRaw<
        {
          id: string;
          secret_ciphertext: string;
          last_accepted_step: bigint | null;
        }[]
      >`SELECT id, secret_ciphertext, last_accepted_step FROM mfa_factors
        WHERE user_id = ${scope.user_id}::uuid
          AND merchant_id IS NOT DISTINCT FROM ${scope.merchant_id}::uuid
          AND status = 'ACTIVE' AND type = 'TOTP' AND created_at <= ${binding.created_at}
          AND (activated_at IS NULL OR activated_at <= ${binding.created_at})
        FOR NO KEY UPDATE`;
      if (!factor) return { error: unavailable };

      const challengeWhere = {
        ...scope,
        id: binding.id,
        purpose: binding.purpose,
        login_transaction_ref: binding.login_transaction_ref,
        consumed_at: null,
        invalidated_at: null,
        expires_at: { gt: new Date() },
        failed_attempts: { lt: 5 },
      };
      const challenge = await tx.mfaChallenge.findFirst({ where: challengeWhere });
      if (!challenge) return { error: unavailable };

      const audit = {
        merchantId: scope.merchant_id,
        userId: scope.user_id,
        actor: `user:${scope.user_id}`,
        resource: `user:${scope.user_id}`,
        correlationId,
        ipAddress: ipHash,
      };
      const userAttempt = await this.rateLimitService.reserveMfaUserAttempt(user.id);
      if (!userAttempt.allowed) {
        await this.logAudit(
          { ...audit, action: 'AUTH_MFA_RATE_LIMITED', details: { scope: 'user' } },
          tx
        );
        return { error: rateLimited(userAttempt.retryAfterSeconds), refundIp: true };
      }
      const now = new Date();
      if (challenge.expires_at <= now) return { error: unavailable };

      const acceptedStep =
        proof.method === 'totp'
          ? verifyTotpCode(
              proof.code,
              decryptMfaSecret(
                factor.secret_ciphertext,
                resolveMfaEncryptionKey(this.config?.MFA_ENCRYPTION_KEY)
              ),
              factor.last_accepted_step,
              now.getTime()
            ).acceptedStep
          : undefined;
      const recoveryCode =
        proof.method === 'recovery'
          ? await tx.mfaRecoveryCode.findFirst({
              where: {
                factor_id: factor.id,
                code_hash: hashRecoveryCode(proof.code),
                consumed_at: null,
              },
              select: { id: true },
            })
          : null;
      const verified = acceptedStep !== undefined || recoveryCode !== null;
      const consumeChallenge = verified || challenge.failed_attempts + 1 >= 5;
      const changed = await tx.mfaChallenge.updateMany({
        where: {
          ...challengeWhere,
          expires_at: { gt: now },
          failed_attempts: challenge.failed_attempts,
        },
        data: {
          ...(consumeChallenge && { consumed_at: now }),
          ...(!verified && { failed_attempts: { increment: 1 } }),
        },
      });
      if (changed.count !== 1) return { error: unavailable };
      if (!verified) {
        await this.logAudit(
          {
            ...audit,
            action: 'AUTH_MFA_CHALLENGE_FAILED',
            details: { method: proof.method },
          },
          tx
        );
        // Return the error so the failure count and audit commit before the HTTP error is thrown.
        return { error: invalidCode };
      }

      if (acceptedStep !== undefined) {
        await tx.mfaFactor.update({
          where: { id: factor.id, ...scope, status: 'ACTIVE' },
          data: { last_accepted_step: acceptedStep },
        });
      }

      let remainingCount = 0;
      if (recoveryCode) {
        const redeemed = await tx.mfaRecoveryCode.updateMany({
          where: { id: recoveryCode.id, factor_id: factor.id, consumed_at: null },
          data: { consumed_at: now, consumed_correlation_id: mfaAuditCorrelationId(correlationId) },
        });
        if (redeemed.count !== 1) throw invalidCode;
        remainingCount = await tx.mfaRecoveryCode.count({
          where: { factor_id: factor.id, consumed_at: null },
        });
        await this.logAudit(
          {
            ...audit,
            action: 'AUTH_MFA_RECOVERY_USED',
            details: { remaining_codes: remainingCount },
          },
          tx
        );
      }

      const session = await this.createLoginSessionAndResponse(
        { ...user, role: locked.role as RoleEnum, status: locked.status, merchant },
        false,
        clientIp,
        correlationId,
        'AUTH_MFA_CHALLENGE_SUCCEEDED',
        'MFA',
        now,
        tx
      );
      return { session, remainingCount, refundUser: userAttempt.reservation };
    });

    if (result.refundIp || result.refundUser) {
      await this.rateLimitService.refundMfaAttempt(ipAttempt.reservation);
    }
    if (result.error === unavailable) {
      await this.logAudit({
        actor: ipHash,
        action: 'AUTH_MFA_CHALLENGE_FAILED',
        resource: 'auth/mfa',
        correlationId,
        ipAddress: ipHash,
        details: { reason: 'challenge_expired_or_invalid' },
      });
    }
    if (result.error) throw result.error;
    if (result.refundUser) await this.rateLimitService.refundMfaAttempt(result.refundUser);
    return result;
  }

  /**
   * POST /auth/mfa/recovery-codes/regenerate (API-AUTH-MFA-RECOVERY-REGENERATE, FEAT-AUTH-05, BR-AUTH-17, AC-AUTH-05-11)
   */
  async regenerateRecoveryCodes(
    userId: string,
    merchantId: string | null,
    dto: MfaRegenerateRecoveryCodesDto,
    clientIp: string,
    correlationId: string
  ) {
    if (!dto.password || !dto.code || !/^\d{6}$/.test(dto.code.trim())) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Mật khẩu và mã xác thực 6 chữ số là bắt buộc để tạo lại mã dự phòng'
      );
    }

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'UNAUTHENTICATED',
        'Người dùng không tồn tại'
      );
    }

    const passwordMatches = await verifyPassword(dto.password, user.password_hash).catch(
      () => false
    );
    if (!passwordMatches) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'INVALID_CREDENTIALS',
        'Mật khẩu xác thực không chính xác'
      );
    }

    const factor = await this.prisma.mfaFactor.findFirst({
      where: { user_id: userId, merchant_id: merchantId, status: 'ACTIVE' },
    });
    if (!factor) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'MFA_CHALLENGE_INVALID',
        'Tài khoản chưa kích hoạt xác thực hai yếu tố'
      );
    }

    const encryptionKey = resolveMfaEncryptionKey(this.config?.MFA_ENCRYPTION_KEY);
    const secret = decryptMfaSecret(factor.secret_ciphertext, encryptionKey);
    const verifyResult = verifyTotpCode(dto.code, secret, factor.last_accepted_step);
    const acceptedStep = verifyResult.acceptedStep;
    if (acceptedStep === undefined) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'MFA_CODE_INVALID',
        'Mã xác thực không chính xác'
      );
    }

    const { plaintext: newPlaintextCodes, hashes: newHashes } = generateRecoveryCodes(10);

    await this.prisma.$transaction(async (tx) => {
      // Acquire the factor before touching recovery codes, as login verification and reset do.
      const advanced = await tx.mfaFactor.updateMany({
        where: {
          id: factor.id,
          user_id: userId,
          merchant_id: merchantId,
          status: 'ACTIVE',
          OR: [{ last_accepted_step: null }, { last_accepted_step: { lt: acceptedStep } }],
        },
        data: { last_accepted_step: acceptedStep },
      });
      if (advanced.count !== 1) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'MFA_CODE_INVALID',
          'Mã xác thực không chính xác'
        );
      }

      await tx.mfaRecoveryCode.deleteMany({
        where: { factor_id: factor.id },
      });

      await tx.mfaRecoveryCode.createMany({
        data: newHashes.map((h) => ({
          factor_id: factor.id,
          code_hash: h,
        })),
      });
    });

    await this.logAudit({
      merchantId,
      userId,
      actor: `user:${userId}`,
      action: 'AUTH_MFA_RECOVERY_REGENERATED',
      resource: `user:${userId}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
      details: { new_codes_count: 10 },
    });

    return {
      data: {
        recovery_codes: newPlaintextCodes,
      },
      meta: { correlation_id: correlationId },
    };
  }

  /**
   * Generates a strong temporary password (>= 12 characters) using CSPRNG with rejection sampling
   * and Fisher-Yates shuffle (Finding 6).
   */
  public generateTemporaryPassword(): string {
    const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
    const lower = 'abcdefghijkmnopqrstuvwxyz';
    const digits = '23456789';
    const special = '!@#$%^&*';

    const getChars = (set: string, count: number) => {
      let res = '';
      for (let i = 0; i < count; i++) {
        res += set[randomInt(set.length)];
      }
      return res;
    };

    const combined = [
      getChars(upper, 3),
      getChars(lower, 4),
      getChars(digits, 3),
      getChars(special, 2),
    ].join('');

    // Uniform Fisher-Yates shuffle using cryptographically secure random integers (CSPRNG)
    const arr = combined.split('');
    for (let i = arr.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr.join('');
  }

  /**
   * FEAT-AUTH-02: Admin-created shop account (AC-ADMIN-01..13)
   * Platform operator provisions initial shop owner accounts without exposing public self-registration.
   */
  async adminCreateShop(
    dto: AdminCreateShopDto,
    clientIp: string,
    correlationId: string,
    actor = 'operator'
  ): Promise<{
    success: boolean;
    data: AdminCreatedShopResult;
    meta: { correlation_id: string };
  }> {
    const fields: CanonicalFieldError[] = [];

    // 1. Merchant name validation (AC-ADMIN-13)
    if (!dto.merchant_name || dto.merchant_name.trim().length < 2) {
      fields.push({
        field: 'merchant_name',
        code: 'REQUIRED',
        message: 'Tên cửa hàng phải có ít nhất 2 ký tự',
      });
    } else if (dto.merchant_name.trim().length > 255) {
      fields.push({
        field: 'merchant_name',
        code: 'MAX_LENGTH',
        message: 'Tên cửa hàng không được vượt quá 255 ký tự',
      });
    }

    const email = dto.email ? dto.email.trim().toLowerCase() : undefined;

    // 2. Canonical phone validation & normalization (AC-ADMIN-11, Finding 5)
    let canonicalPhone: string | undefined;
    if (dto.phone !== undefined && dto.phone !== null) {
      const rawPhone = String(dto.phone).trim();
      if (rawPhone.length > 0) {
        // Reject non-numeric characters (excluding leading '+' and common whitespace/dash separators)
        if (/[^0-9+\s.-]/.test(rawPhone)) {
          fields.push({
            field: 'phone',
            code: 'INVALID_FORMAT',
            message: 'Số điện thoại không hợp lệ theo định dạng Việt Nam',
          });
        } else {
          const cleanDigits = rawPhone.replace(/[\s.-]/g, '');
          let normalized = cleanDigits;
          if (cleanDigits.startsWith('+84')) {
            normalized = `0${cleanDigits.slice(3)}`;
          } else if (cleanDigits.startsWith('84') && cleanDigits.length === 11) {
            normalized = `0${cleanDigits.slice(2)}`;
          }

          // Strict Vietnamese mobile pattern: starts with 0, followed by 3, 5, 7, 8, 9, then 8 digits
          if (!/^0[35789][0-9]{8}$/.test(normalized)) {
            fields.push({
              field: 'phone',
              code: 'INVALID_FORMAT',
              message: 'Số điện thoại không hợp lệ theo định dạng Việt Nam',
            });
          } else {
            canonicalPhone = normalized;
          }
        }
      }
    }
    const phone = canonicalPhone;

    // Contact identifiers requirement (AC-ADMIN-09, AC-ADMIN-10)
    if (!email && !phone) {
      fields.push({
        field: 'email',
        code: 'REQUIRED',
        message: 'Phải cung cấp ít nhất email hoặc số điện thoại',
      });
    }

    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      fields.push({
        field: 'email',
        code: 'INVALID_FORMAT',
        message: 'Định dạng email không hợp lệ',
      });
    }

    // 3. Password validation (AC-ADMIN-07, AC-ADMIN-12)
    const customPassword =
      dto.password !== undefined && dto.password !== null && dto.password !== ''
        ? dto.password
        : undefined;

    if (customPassword && customPassword.length < 8) {
      fields.push({
        field: 'password',
        code: 'TOO_SHORT',
        message: 'Mật khẩu phải có độ dài tối thiểu 8 ký tự',
      });
    }

    if (fields.length > 0) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Dữ liệu đăng ký cửa hàng không hợp lệ',
        false,
        'Vui lòng sửa các trường bị lỗi và thử lại',
        fields
      );
    }

    const passwordIsTemporary = !customPassword;

    // 4. Duplicate identifier check & Idempotent setup retry (AC-ADMIN-08, Finding 4)
    const existingUsers = await this.prisma.user.findMany({
      where: {
        OR: [...(email ? [{ email }] : []), ...(phone ? [{ phone }] : [])],
      },
      include: {
        merchant: true,
      },
    });

    if (existingUsers.length > 0) {
      const match = existingUsers[0];
      const matchMerchant = match.merchant;
      const isSameMerchantRetry =
        existingUsers.length === 1 &&
        matchMerchant != null &&
        matchMerchant.name.trim().toLowerCase() === dto.merchant_name.trim().toLowerCase() &&
        match.role === RoleEnum.OWNER;

      if (isSameMerchantRetry && matchMerchant != null) {
        // Canonical retry that resends the one-time setup without creating a second shop
        if (passwordIsTemporary) {
          const rawRetrySetupToken = randomBytes(32).toString('hex');
          const hashedToken = this.hashSecret(rawRetrySetupToken);
          const ttlSeconds = this.config?.PASSWORD_RESET_TTL_SECONDS || 3600 * 24;
          const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
          const channel = email ? 'email' : 'phone';
          const identifier = (email || phone)!;

          await this.prisma.passwordResetToken.create({
            data: {
              user_id: match.id,
              token: hashedToken,
              channel,
              identifier,
              expires_at: expiresAt,
            },
          });

          if (this.deliveryAdapter) {
            const baseUrl = this.config?.FRONTEND_URL || 'http://localhost:3000';
            try {
              const result = await this.deliveryAdapter.sendVerification({
                channel,
                recipient: identifier,
                purpose: 'password_reset',
                link: `${baseUrl}/reset-password?token=${rawRetrySetupToken}`,
              });
              if (!result.success) throw new Error('DELIVERY_FAILED');
            } catch {
              throw new CanonicalApiException(
                HttpStatus.SERVICE_UNAVAILABLE,
                'DELIVERY_FAILED',
                'Không thể gửi liên kết thiết lập tài khoản qua email/số điện thoại',
                true,
                'Vui lòng thử lại sau'
              );
            }
          }
        }

        await this.logAudit({
          merchantId: matchMerchant.id,
          userId: match.id,
          actor: actor || 'operator',
          action: 'ADMIN_RETRY_SHOP_SETUP',
          resource: `merchant:${matchMerchant.id}`,
          correlationId,
          ipAddress: this.hashIp(clientIp),
          details: {
            merchant_code: matchMerchant.code,
            password_is_temporary: passwordIsTemporary,
            is_retry: true,
          },
        });

        return {
          success: true,
          data: {
            merchant: {
              id: matchMerchant.id,
              name: matchMerchant.name,
              code: matchMerchant.code,
              status: matchMerchant.status,
              created_at: matchMerchant.created_at,
            },
            user: {
              id: match.id,
              merchant_id: match.merchant_id || matchMerchant.id,
              full_name: match.full_name,
              email: match.email,
              phone: match.phone,
              role: match.role,
              status: match.status,
              email_verified_at: match.email_verified_at,
              phone_verified_at: match.phone_verified_at,
            },
            password_is_temporary: passwordIsTemporary,
          },
          meta: {
            correlation_id: correlationId,
          },
        };
      }

      const conflictField = match.email && match.email === email ? 'email' : 'phone';
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'Email hoặc số điện thoại đã tồn tại trên hệ thống',
        false,
        'Vui lòng sử dụng thông tin khác hoặc liên hệ bộ phận hỗ trợ',
        [
          {
            field: conflictField,
            code: 'DUPLICATE',
            message: `${conflictField === 'email' ? 'Email' : 'Số điện thoại'} đã tồn tại trên hệ thống`,
          },
        ]
      );
    }

    // 5. Password generation & hashing
    const finalPassword = customPassword || this.generateTemporaryPassword();
    const passwordHash = await hashPassword(finalPassword);
    const rawSetupToken = passwordIsTemporary ? randomBytes(32).toString('hex') : undefined;

    const fullName = dto.full_name?.trim() || dto.merchant_name.trim();
    let merchant: any = null;
    let user: any = null;
    let lastError: unknown = null;

    // 6. Atomic creation with collision retry for merchant code (AC-ADMIN-03, 04, 05, 06)
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const merchantCode = this.generateMerchantCode(dto.merchant_name);
        const created = await this.prisma.$transaction(async (tx) => {
          const newMerchant = await tx.merchant.create({
            data: {
              name: dto.merchant_name.trim(),
              code: merchantCode,
              status: 'active',
            },
          });

          const now = new Date();
          const newUser = await tx.user.create({
            data: {
              merchant_id: newMerchant.id,
              full_name: fullName,
              email: email || null,
              phone: phone || null,
              password_hash: passwordHash,
              role: RoleEnum.OWNER,
              status: 'active',
              email_verified_at: email ? now : null,
              phone_verified_at: phone ? now : null,
              terms_accepted_at: now,
              terms_version: 'v1.0',
            },
          });

          if (passwordIsTemporary && rawSetupToken) {
            const hashedToken = this.hashSecret(rawSetupToken);
            const ttlSeconds = this.config?.PASSWORD_RESET_TTL_SECONDS || 3600 * 24;
            const expiresAt = new Date(Date.now() + ttlSeconds * 1000);
            const channel = email ? 'email' : 'phone';
            const identifier = (email || phone)!;

            await tx.passwordResetToken.create({
              data: {
                user_id: newUser.id,
                token: hashedToken,
                channel,
                identifier,
                expires_at: expiresAt,
              },
            });
          }

          return { merchant: newMerchant, user: newUser };
        });

        merchant = created.merchant;
        user = created.user;
        break;
      } catch (err: unknown) {
        lastError = err;
        if (err instanceof CanonicalApiException) {
          throw err;
        }
        if (this.isUniqueConstraintViolation(err)) {
          const target = (err as { meta?: { target?: string[] | string } })?.meta?.target;
          const isMerchantCodeCollision =
            (Array.isArray(target) && target.includes('code')) ||
            (typeof target === 'string' && target.includes('merchants_code_key'));

          if (isMerchantCodeCollision) {
            continue;
          }

          throw new CanonicalApiException(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_ERROR',
            'Email hoặc số điện thoại đã tồn tại trên hệ thống',
            false,
            'Vui lòng sử dụng thông tin khác',
            [
              {
                field: email ? 'email' : 'phone',
                code: 'DUPLICATE',
                message: `${email ? 'Email' : 'Số điện thoại'} đã tồn tại trên hệ thống`,
              },
            ]
          );
        }
        throw err;
      }
    }

    if (!merchant || !user) {
      if (lastError instanceof CanonicalApiException) {
        throw lastError;
      }
      throw new CanonicalApiException(
        HttpStatus.CONFLICT,
        'MERCHANT_CODE_COLLISION',
        'Không thể tạo mã cửa hàng duy nhất sau nhiều lần thử',
        true,
        'Vui lòng thử lại với tên cửa hàng khác'
      );
    }

    // 7. Post-commit setup token delivery with reconciliation support (Finding 5)
    // External delivery adapter is invoked outside $transaction after DB commit.
    if (passwordIsTemporary && rawSetupToken && this.deliveryAdapter) {
      const baseUrl = this.config?.FRONTEND_URL || 'http://localhost:3000';
      const channel = email ? 'email' : 'phone';
      const identifier = (email || phone)!;
      try {
        const result = await this.deliveryAdapter.sendVerification({
          channel,
          recipient: identifier,
          purpose: 'password_reset',
          link: `${baseUrl}/reset-password?token=${rawSetupToken}`,
        });
        if (!result.success) throw new Error('DELIVERY_FAILED');
      } catch (deliverErr: any) {
        throw new CanonicalApiException(
          HttpStatus.SERVICE_UNAVAILABLE,
          'DELIVERY_FAILED',
          'Không thể gửi liên kết thiết lập tài khoản qua email/số điện thoại',
          true,
          'Vui lòng thử lại sau',
          [
            {
              field: channel,
              code: 'DELIVERY_FAILED',
              message: 'Gửi thông báo thiết lập thất bại',
            },
          ]
        );
      }
    }

    // 7. Audit log (No PII)
    await this.logAudit({
      merchantId: merchant.id,
      userId: user.id,
      actor: actor || 'operator',
      action: 'ADMIN_CREATE_SHOP',
      resource: `merchant:${merchant.id}`,
      correlationId,
      ipAddress: this.hashIp(clientIp),
      details: {
        merchant_code: merchant.code,
        password_is_temporary: passwordIsTemporary,
        has_email: Boolean(email),
        has_phone: Boolean(phone),
      },
    });

    return {
      success: true,
      data: {
        merchant: {
          id: merchant.id,
          name: merchant.name,
          code: merchant.code,
          status: merchant.status,
          created_at: merchant.created_at,
        },
        user: {
          id: user.id,
          merchant_id: user.merchant_id,
          full_name: user.full_name,
          email: user.email,
          phone: user.phone,
          role: user.role,
          status: user.status,
          email_verified_at: user.email_verified_at,
          phone_verified_at: user.phone_verified_at,
        },
        password_is_temporary: passwordIsTemporary,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }

  /**
   * FEAT-AUTH-02: Admin list shops
   */
  async adminListShops(
    query: AdminListShopsQuery,
    correlationId: string
  ): Promise<{
    success: boolean;
    data: { shops: any[]; total: number };
    meta: { correlation_id: string };
  }> {
    const limit = Math.min(Math.max(Number(query.limit) || 20, 1), 100);
    const offset = Math.max(Number(query.offset) || 0, 0);
    const search = query.search?.trim();

    const where: any = search
      ? {
          OR: [
            { name: { contains: search, mode: 'insensitive' } },
            { code: { contains: search, mode: 'insensitive' } },
          ],
        }
      : {};

    const [total, merchants] = await Promise.all([
      this.prisma.merchant.count({ where }),
      this.prisma.merchant.findMany({
        where,
        take: limit,
        skip: offset,
        orderBy: { created_at: 'desc' },
        include: {
          users: {
            where: { role: RoleEnum.OWNER },
            take: 1,
            select: {
              id: true,
              full_name: true,
              email: true,
              phone: true,
              status: true,
            },
          },
          _count: {
            select: { users: true },
          },
        },
      }),
    ]);

    const formattedShops = merchants.map((m) => {
      const owner = m.users[0] || null;
      return {
        id: m.id,
        name: m.name,
        code: m.code,
        status: m.status,
        lifecycle_state: m.lifecycle_state,
        created_at: m.created_at,
        user_count: m._count.users,
        owner: owner
          ? {
              id: owner.id,
              full_name: owner.full_name,
              email: owner.email,
              phone: owner.phone,
            }
          : null,
      };
    });

    return {
      success: true,
      data: {
        shops: formattedShops,
        total,
      },
      meta: {
        correlation_id: correlationId,
      },
    };
  }
}
