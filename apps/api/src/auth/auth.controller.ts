import {
  Controller,
  Post,
  Get,
  UseGuards,
  Body,
  Req,
  Header,
  Res,
  HttpCode,
  HttpStatus,
  Inject,
  UseFilters,
  UsePipes,
} from '@nestjs/common';
import { type Request, type Response } from 'express';
import { extractClientIp } from '../utils/ip.util';
import {
  AuthService,
  type RegisterDto,
  type VerifyEmailDto,
  type VerifyPhoneDto,
  type ResendVerificationDto,
  type ForgotPasswordDto,
  type VerifyResetTokenDto,
  type ResetPasswordDto,
  type LoginDto,
  type LoginOtpRequestDto,
  type LoginOtpVerifyDto,
  type MfaSetupDto,
  type MfaSetupVerifyDto,
  type MfaChallengeVerifyDto,
  type MfaRecoveryVerifyDto,
  type MfaRegenerateRecoveryCodesDto,
} from './auth.service';
import { CanonicalExceptionFilter } from './canonical-exception.filter';
import { normalizeCorrelationId } from '@shipde/config';
import { setSessionCookie } from '../session/session-cookie';
import { SessionGuard } from '../session/session.guard';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { FlatScalarBodyPipe } from './flat-body.pipe';

@Controller('auth')
@ThrottleBucket('auth')
@UsePipes(new FlatScalarBodyPipe())
@UseFilters(CanonicalExceptionFilter)
export class AuthController {
  constructor(@Inject(AuthService) private readonly authService: AuthService) {}

  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  async register(
    @Body() dto: RegisterDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);

    const result = await this.authService.register(dto, clientIp, correlationId);
    return res.status(HttpStatus.CREATED).json(result);
  }

  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const result = await this.authService.verifyEmail(dto, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  @Post('verify-phone')
  @HttpCode(HttpStatus.OK)
  async verifyPhone(
    @Body() dto: VerifyPhoneDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const result = await this.authService.verifyPhone(dto, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  @Post('verify/resend')
  @HttpCode(HttpStatus.OK)
  async resendVerification(
    @Body() dto: ResendVerificationDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.resendVerification(dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  async forgotPassword(
    @Body() dto: ForgotPasswordDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.forgotPassword(dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  @Post('verify-reset-token')
  @HttpCode(HttpStatus.OK)
  async verifyResetToken(
    @Body() dto: VerifyResetTokenDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.verifyResetToken(dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  async resetPassword(
    @Body() dto: ResetPasswordDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.resetPassword(dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * FEAT-AUTH-03: password login. 200 AUTHENTICATED, or canonical
   * 400/401/403/429 errors (INVALID_CREDENTIALS, status gates, RATE_LIMITED).
   */
  @Post('login')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async login(@Body() dto: LoginDto, @Req() req: Request, @Res() res: Response): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.login(dto, clientIp, correlationId);
    setSessionCookie(req, res, result);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * FEAT-AUTH-03: request a login OTP (gated by AUTH_LOGIN_OTP_ENABLED).
   * Generic OTP_SENT response; anti-enumeration semantics.
   */
  @Post('login/otp/request')
  @HttpCode(HttpStatus.OK)
  async requestLoginOtp(
    @Body() dto: LoginOtpRequestDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.requestLoginOtp(dto, clientIp, correlationId);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * FEAT-AUTH-03: verify a login OTP and issue a session.
   * Canonical errors: OTP_ALREADY_CONSUMED / OTP_EXPIRED (410), INVALID_OTP (400),
   * OTP_MAX_ATTEMPTS_EXCEEDED (429), status gates (403).
   */
  @Post('login/otp/verify')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async verifyLoginOtp(
    @Body() dto: LoginOtpVerifyDto,
    @Req() req: Request,
    @Res() res: Response
  ): Promise<Response> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.verifyLoginOtp(dto, clientIp, correlationId);
    setSessionCookie(req, res, result);
    return res.status(HttpStatus.OK).json(result);
  }

  /**
   * GET /auth/mfa/status (API-AUTH-MFA-STATUS, FEAT-AUTH-05)
   */
  @Get('mfa/status')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async getMfaStatus(@Req() req: any): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const role = req.userRole || req.jwtClaims?.role;
    return this.authService.getMfaStatus(userId, merchantId, role, correlationId);
  }

  /**
   * POST /auth/mfa/setup (API-AUTH-MFA-SETUP, FEAT-AUTH-05)
   */
  @Post('mfa/setup')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async startMfaSetup(@Body() dto: MfaSetupDto, @Req() req: any): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    return this.authService.startMfaSetup(userId, merchantId, dto, clientIp, correlationId);
  }

  /**
   * POST /auth/mfa/setup/verify (API-AUTH-MFA-SETUP-VERIFY, FEAT-AUTH-05)
   */
  @Post('mfa/setup/verify')
  @Header('Cache-Control', 'private, no-store')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async verifyMfaSetup(
    @Body() dto: MfaSetupVerifyDto,
    @Req() req: any,
    @Res({ passthrough: true }) res: Response
  ): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const result = await this.authService.verifyMfaSetup(
      userId,
      merchantId,
      dto,
      clientIp,
      correlationId
    );
    setSessionCookie(req, res, result);
    return result;
  }

  /**
   * POST /auth/mfa/challenge/verify (API-AUTH-MFA-CHALLENGE-VERIFY, FEAT-AUTH-05)
   */
  @Post('mfa/challenge/verify')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async verifyMfaChallenge(
    @Body() dto: MfaChallengeVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.verifyMfaChallenge(dto, clientIp, correlationId);
    setSessionCookie(req, res, result);
    return result;
  }

  /**
   * POST /auth/mfa/recovery/verify (API-AUTH-MFA-RECOVERY-VERIFY, FEAT-AUTH-05)
   */
  @Post('mfa/recovery/verify')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async verifyMfaRecovery(
    @Body() dto: MfaRecoveryVerifyDto,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response
  ): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const result = await this.authService.verifyMfaRecovery(dto, clientIp, correlationId);
    setSessionCookie(req, res, result);
    return result;
  }

  /**
   * POST /auth/mfa/recovery-codes/regenerate (API-AUTH-MFA-RECOVERY-REGENERATE, FEAT-AUTH-05)
   */
  @Post('mfa/recovery-codes/regenerate')
  @UseGuards(SessionGuard)
  @HttpCode(HttpStatus.OK)
  async regenerateRecoveryCodes(
    @Body() dto: MfaRegenerateRecoveryCodesDto,
    @Req() req: any
  ): Promise<any> {
    const correlationId = (req as any).correlationId || normalizeCorrelationId();
    const clientIp = extractClientIp(req);
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    return this.authService.regenerateRecoveryCodes(
      userId,
      merchantId,
      dto,
      clientIp,
      correlationId
    );
  }
}
