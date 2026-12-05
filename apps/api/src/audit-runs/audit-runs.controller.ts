import {
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { AuditRunResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { RUN_AUDIT_PERMISSION } from '../expected-fees/expected-fee.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { AuditRunsService } from './audit-runs.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** A session without its own shop is refused before any shop read. */
function shopActor(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

/** Written with res.end so Express adds no ETag; a stored run is never served from a cache. */
function send(res: Response, status: number, body: AuditRunResponse) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * FEAT-AUD-08 A1: createShipmentAuditRun and getAuditRun. The guard checks one permission; the
 * service re-reads session, both permissions and scope. The /orders envelope filter is reused.
 */
@Controller('api/v1')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class AuditRunsController {
  constructor(@Inject(AuditRunsService) private readonly runs: AuditRunsService) {}

  /** 201 for a new run; 200 when the Idempotency-Key replays the run it already created. */
  @Post('shipments/:id/audit-runs')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async create(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { run, created } = await this.runs.create(actor, id, key, correlation_id);
    send(res, created ? 201 : 200, { data: run, meta: { correlation_id } });
  }

  @Get('audit-runs/:id')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const run = await this.runs.read(actor, id, correlation_id);
    send(res, 200, { data: run, meta: { correlation_id } });
  }
}
