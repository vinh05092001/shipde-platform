import {
  Body,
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
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { PickupHandoverService } from './pickup-handover.service';
import { PICKUP_PERMISSION, PickupRequestsService } from './pickup-requests.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-PUP-01 A1 pickup requests and the FEAT-PUP-02 A1 handover. Every route needs a shop session and shipment:print_handover; the
 * canonical /orders envelope filter is reused (D8).
 */
@Controller('api/v1/pickup-requests')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class PickupRequestsController {
  constructor(
    @Inject(PickupRequestsService) private readonly pickups: PickupRequestsService,
    @Inject(PickupHandoverService) private readonly handovers: PickupHandoverService
  ) {}

  /** A session without its own shop is refused before any shop row, path or body is read. */
  private shopActor(req: ShopRequest): ActorContext {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Post()
  @RequirePermissions(PICKUP_PERMISSION)
  async create(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 201, await this.pickups.create(actor, body, key, cid));
  }

  /** FEAT-PUP-02: record the parcels the courier took against the request. */
  @Post(':id/handover')
  @RequirePermissions(PICKUP_PERMISSION)
  async handover(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = this.shopActor(req);
    const cid = correlationOf(req, res);
    sendJson(res, 201, await this.handovers.record(actor, id, body, key, cid));
  }

  @Get(':id/handover')
  @RequirePermissions(PICKUP_PERMISSION)
  async handoverDetail(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string
  ) {
    const actor = this.shopActor(req);
    sendJson(res, 200, await this.handovers.detail(actor, id, correlationOf(req, res)));
  }

  @Get(':id')
  @RequirePermissions(PICKUP_PERMISSION)
  async detail(@Req() req: ShopRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = this.shopActor(req);
    sendJson(res, 200, await this.pickups.detail(actor, id, correlationOf(req, res)));
  }
}
