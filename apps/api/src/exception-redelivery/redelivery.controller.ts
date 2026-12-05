import {
  Body,
  Controller,
  Headers,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { RedeliveryFilter } from './redelivery.filter';
import { ChecklistService } from './checklist.service';
import { REDELIVERY_PERMISSION } from './redelivery-case';
import { RedeliveryService } from './redelivery.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-EXC-04 redelivery of a delivery exception. Needs a shop session and shipment:cancel_redeliver. */
@Controller('api/v1/exceptions')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RedeliveryFilter)
export class RedeliveryController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(RedeliveryService) private readonly redelivery: RedeliveryService,
    @Inject(ChecklistService) private readonly checklist: ChecklistService
  ) {}

  /** A session without its own shop, or a platform operator, is refused before any shop read. */
  private async shopActor(req: ShopRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  /** 201 for a new request, 200 when the Idempotency-Key replays an earlier one. */
  @Post(':id/redelivery')
  @RequirePermissions(REDELIVERY_PERMISSION)
  async request(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    const result = await this.redelivery.request(actor, id, body, key, cid);
    sendJson(res, result.status, result.body);
  }

  /** A2 (D11): ticks one manual checklist step; 200, also when the step was already done. */
  @Post(':id/redelivery/:requestId/checklist')
  @RequirePermissions(REDELIVERY_PERMISSION)
  async tick(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    const result = await this.checklist.tick(actor, id, requestId, body, cid);
    sendJson(res, result.status, result.body);
  }

  /** A2 (D12): closes a complete checklist; 200, also when it was already closed. */
  @Post(':id/redelivery/:requestId/close')
  @RequirePermissions(REDELIVERY_PERMISSION)
  async close(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Param('requestId') requestId: string,
    @Body() body: unknown
  ) {
    const actor = await this.shopActor(req);
    const cid = correlationOf(req, res);
    const result = await this.checklist.close(actor, id, requestId, body, cid);
    sendJson(res, result.status, result.body);
  }
}
