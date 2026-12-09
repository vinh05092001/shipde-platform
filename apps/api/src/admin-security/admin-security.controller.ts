import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Put,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { CanonicalExceptionFilter } from '../auth/canonical-exception.filter';
import { extractClientIp } from '../utils/ip.util';
import { isUuid, mfaResetCommand, revokeCommand, settingsCommand } from './admin-security.input';
import { AdminSecurityService, type Operator } from './admin-security.service';

type AdminRequest = Request & {
  userId: string;
  sessionId: string;
  sessionTokenHash: string;
  correlationId?: string;
};

/** FEAT-ADM-07: platform admin security operations on one shop (D7). */
@Controller('api/v1/admin/shops/:merchantId')
@UseGuards(AdminAuthGuard)
@UseFilters(CanonicalExceptionFilter)
export class AdminSecurityController {
  constructor(@Inject(AdminSecurityService) private readonly service: AdminSecurityService) {}

  @Get('security')
  read(@Param('merchantId') id: string, @Req() req: AdminRequest, @Res() res: Response) {
    return this.respond(req, res, 200, () => this.service.read(id, operator(req)));
  }

  @Put('security')
  update(
    @Param('merchantId') id: string,
    @Req() req: AdminRequest,
    @Res() res: Response,
    @Body() body: unknown
  ) {
    return this.respond(req, res, 200, (cid) =>
      this.service.updateSettings(id, operator(req), settingsCommand(body), cid)
    );
  }

  @Post('sessions/revoke')
  revoke(
    @Param('merchantId') id: string,
    @Req() req: AdminRequest,
    @Res() res: Response,
    @Body() body: unknown
  ) {
    return this.respond(req, res, 200, (cid) =>
      this.service.revokeSessions(id, operator(req), revokeCommand(body), cid)
    );
  }

  @Post('users/:userId/mfa-reset')
  resetMfa(
    @Param('merchantId') id: string,
    @Param('userId') userId: string,
    @Req() req: AdminRequest,
    @Res() res: Response,
    @Body() body: unknown
  ) {
    return this.respond(req, res, 200, (cid) =>
      this.service.resetMfa(id, userId, operator(req), mfaResetCommand(body), cid)
    );
  }

  private async respond(
    req: AdminRequest,
    res: Response,
    status: number,
    work: (correlationId: string) => Promise<unknown>
  ) {
    const correlation_id = isUuid(req.correlationId) ? req.correlationId : randomUUID();
    const data = await work(correlation_id);
    res
      .status(status)
      .set('x-correlation-id', correlation_id)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }
}

function operator(req: AdminRequest): Operator {
  return {
    userId: req.userId,
    sessionId: req.sessionId,
    sessionTokenHash: req.sessionTokenHash,
    clientIp: extractClientIp(req),
  };
}
