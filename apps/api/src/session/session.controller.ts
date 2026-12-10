import {
  Controller,
  Inject,
  Get,
  Delete,
  Patch,
  Body,
  Param,
  Post,
  Req,
  Res,
  Header,
  HttpCode,
  HttpStatus,
  UseGuards,
} from '@nestjs/common';
import { SessionService, type RevokeAllDto } from './session.service';
import { normalizeCorrelationId } from '@shipde/config';
import type { Response } from 'express';
import { clearSessionCookie, readSessionCredential } from './session-cookie';
import { SessionGuard } from './session.guard';
import { SessionIdPipe } from './session-id.pipe';
import { extractClientIp } from '../utils/ip.util';

/**
 * FEAT-AUTH-06 — Session management controller.
 */
@Controller('api/v1/sessions')
@UseGuards(SessionGuard)
export class SessionController {
  constructor(@Inject(SessionService) private readonly sessionService: SessionService) {}

  /** GET /api/v1/sessions — List active sessions for current user */
  @Get()
  @Header('Cache-Control', 'private, no-store')
  async list(@Req() req: any) {
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const currentSessionHash = req.sessionTokenHash as string | undefined;
    const correlationId: string = req.correlationId || normalizeCorrelationId();
    return this.sessionService.list(userId, merchantId, currentSessionHash, correlationId);
  }

  /** DELETE /api/v1/sessions/:sessionId — Revoke a single session */
  @Delete(':sessionId')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async revoke(
    @Param('sessionId', SessionIdPipe) sessionId: string,
    @Req() req: any,
    @Res({ passthrough: true }) res?: Response
  ) {
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const correlationId: string = req.correlationId || normalizeCorrelationId();
    const ip = extractClientIp(req);
    const result = await this.sessionService.revoke(
      sessionId,
      userId,
      merchantId,
      correlationId,
      undefined,
      ip
    );
    if (res && sessionId === req.sessionId && readSessionCredential(req).fromCookie)
      clearSessionCookie(res);
    return result;
  }

  /** POST /api/v1/sessions/revoke-all — Revoke all sessions (logout everywhere) */
  @Post('revoke-all')
  @Header('Cache-Control', 'private, no-store')
  @HttpCode(HttpStatus.OK)
  async revokeAll(@Body() dto: RevokeAllDto, @Req() req: any) {
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const currentSessionId = req.sessionId as string | undefined;
    const correlationId: string = req.correlationId || normalizeCorrelationId();
    const ip = extractClientIp(req);
    return this.sessionService.revokeAll(
      userId,
      merchantId,
      currentSessionId,
      dto,
      correlationId,
      ip
    );
  }

  /** PATCH /api/v1/sessions/:sessionId/heartbeat — Update last activity */
  @Patch(':sessionId/heartbeat')
  @Header('Cache-Control', 'private, no-store')
  async heartbeat(@Param('sessionId', SessionIdPipe) sessionId: string, @Req() req: any) {
    const userId = req.userId as string;
    const merchantId = req.merchantId as string;
    const currentSessionId = req.sessionId as string | undefined;
    return this.sessionService.heartbeat(sessionId, userId, merchantId, currentSessionId);
  }
}
