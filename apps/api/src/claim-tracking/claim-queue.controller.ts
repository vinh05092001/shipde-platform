import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { ClaimQueueService, QUEUE_PERMISSION } from './claim-queue.service';

type QueueRequest = Request & { actorContext?: ActorContext; correlationId?: string };

@Controller('api/v1/claims')
@UseFilters(OrderErrorFilter)
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@RequirePermissions(QUEUE_PERMISSION)
export class ClaimQueueController {
  constructor(@Inject(ClaimQueueService) private readonly queue: ClaimQueueService) {}

  @Get()
  list(@Req() req: QueueRequest, @Res() res: Response) {
    return this.read(req, res, 'list');
  }

  @Get('summary')
  summary(@Req() req: QueueRequest, @Res() res: Response) {
    return this.read(req, res, 'summary');
  }

  private async read(req: QueueRequest, res: Response, mode: 'list' | 'summary') {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const data = await this.queue.read(actor, req.query, mode);
    sendJson(res, 200, { data, meta: { correlation_id: correlationOf(req, res) } });
  }
}
