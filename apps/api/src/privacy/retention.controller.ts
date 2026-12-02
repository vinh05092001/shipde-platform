import { Controller, Get, Inject, Put, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { retentionInput } from './retention-input';
import { RetentionExceptionFilter } from './retention.filter';
import {
  CONFIG_PERMISSION,
  RetentionService,
  VIEW_PERMISSION,
  type RetentionActor,
} from './retention.service';

type RetentionRequest = Request & {
  correlationId?: string;
  actorContext?: ActorContext;
  retentionRaw?: string;
};

/** No ETag and no caching: written with `res.end`, so a conditional GET never gets 304. */
function send(res: Response, body: unknown) {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** FEAT-SEC-01 A1: listRetentionPolicies and setRetentionPolicy. */
@Controller('api/v1/privacy/retention-policies')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RetentionExceptionFilter)
export class RetentionController {
  constructor(@Inject(RetentionService) private readonly retention: RetentionService) {}

  /** The tenant comes only from the session; a session without a shop is 403 before any read. */
  private actor(req: RetentionRequest): RetentionActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  private correlation(req: RetentionRequest) {
    return req.correlationId || normalizeCorrelationId();
  }

  @Get()
  @RequirePermissions(VIEW_PERMISSION)
  async list(@Req() req: RetentionRequest, @Res() res: Response) {
    const data = await this.retention.list(this.actor(req));
    send(res, { data, meta: { correlation_id: this.correlation(req) } });
  }

  @Put()
  @RequirePermissions(CONFIG_PERMISSION)
  async set(@Req() req: RetentionRequest, @Res() res: Response) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const input = retentionInput(req.body, req.retentionRaw);
    const data = await this.retention.set(actor, input, correlation_id);
    send(res, { data, meta: { correlation_id } });
  }
}
