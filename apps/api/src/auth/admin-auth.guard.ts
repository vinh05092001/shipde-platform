import {
  CanActivate,
  ExecutionContext,
  HttpStatus,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { RoleEnum, SessionStatusEnum } from '@prisma/client';
import { type Request } from 'express';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { SessionService, inactivityThreshold, isSessionUsable } from '../session/session.service';
import { CanonicalApiException } from './auth.service';
import {
  readSessionCredential,
  requireCookieOrigin,
  requireMatchingCookieSession,
} from '../session/session-cookie';
import { type AccessTokenClaims, resolveAccessTokenSecret, verifyAccessToken } from './token.util';

@Injectable()
export class AdminAuthGuard implements CanActivate {
  private readonly sessionService: SessionService;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(SessionService) sessionService?: SessionService
  ) {
    this.sessionService = sessionService ?? new SessionService(prisma);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<Request>();

    const { token: rawToken, fromCookie } = readSessionCredential(req);
    if (fromCookie) requireCookieOrigin(req);
    if (rawToken === undefined) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên đăng nhập không tồn tại hoặc đã hết hạn',
        false,
        'Vui lòng đăng nhập với tài khoản Quản trị viên nền tảng'
      );
    }

    if (!rawToken || !rawToken.startsWith('v1.')) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên đăng nhập không hợp lệ',
        false,
        'Vui lòng đăng nhập lại'
      );
    }

    let jwtClaims: AccessTokenClaims;
    try {
      const secret = resolveAccessTokenSecret(process.env.AUTH_TOKEN_SECRET);
      jwtClaims = verifyAccessToken(rawToken, secret);
    } catch {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
        false,
        'Vui lòng đăng nhập lại'
      );
    }

    if (jwtClaims.scope === 'setup') {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Tài khoản của bạn bắt buộc phải hoàn tất thiết lập MFA trước khi truy cập khu vực quản trị',
        false,
        'Vui lòng hoàn thành thiết lập xác thực hai yếu tố'
      );
    }

    if (fromCookie) requireMatchingCookieSession(req, jwtClaims.sid);

    // Validate token and session lifecycle through the canonical SessionService (BR-SESS-01..04).
    const tokenHash = createHash('sha256').update(rawToken).digest('hex');
    const validatedSession = await this.sessionService.validateSession(tokenHash, {
      userId: jwtClaims.sub,
      merchantId: jwtClaims.mid ?? null,
    });

    if (!validatedSession || validatedSession.sessionId !== jwtClaims.sid) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
        false,
        'Vui lòng đăng nhập lại'
      );
    }

    // Re-read the live session and user to deny revoked flags and suspended/non-platform accounts.
    const now = new Date();
    const session = await this.prisma.deviceSession.findFirst({
      where: {
        id: validatedSession.sessionId,
        user_id: validatedSession.userId,
        merchant_id: validatedSession.merchantId,
        session_token_hash: tokenHash,
        status: SessionStatusEnum.ACTIVE,
        is_revoked: false,
        expires_at: { gt: now },
        last_active_at: { gt: inactivityThreshold(now) },
      },
      include: {
        user: true,
      },
    });

    if (!session || !session.user || !isSessionUsable(session, now)) {
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
        false,
        'Vui lòng đăng nhập lại'
      );
    }

    const isActivePlatformAdmin =
      validatedSession.merchantId === null &&
      session.merchant_id === null &&
      session.user.role === RoleEnum.PLATFORM_ADMIN &&
      session.user.merchant_id === null &&
      isUserActiveStatus(session.user.status);

    if (!isActivePlatformAdmin) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'FORBIDDEN',
        'Truy cập bị từ chối: Yêu cầu quyền quản trị viên nền tảng (PLATFORM_ADMIN)',
        false,
        'Chỉ quản trị viên nền tảng mới có quyền truy cập khu vực này'
      );
    }

    // A platform-admin session must have passed MFA; a password-only session never reaches admin data.
    if (session.auth_assurance !== 'MFA' || !session.mfa_verified_at) {
      throw new CanonicalApiException(
        HttpStatus.FORBIDDEN,
        'MFA_REQUIRED',
        'Khu vực quản trị yêu cầu phiên đăng nhập đã xác thực hai yếu tố (MFA)',
        false,
        'Vui lòng đăng xuất rồi đăng nhập lại và hoàn tất xác thực hai yếu tố'
      );
    }

    (req as any).userId = session.user.id;
    (req as any).merchantId = validatedSession.merchantId;
    (req as any).sessionId = validatedSession.sessionId;
    (req as any).sessionTokenHash = tokenHash;
    (req as any).authAssurance = validatedSession.authAssurance;
    (req as any).mfaVerifiedAt = validatedSession.mfaVerifiedAt;
    (req as any).adminActor = session.user.id;
    (req as any).user = session.user;
    (req as any).session = session;
    return true;
  }
}
