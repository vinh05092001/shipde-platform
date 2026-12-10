import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ShipmentListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { SHIPMENT_LIST_PERMISSION, ShipmentListService } from './shipment-list.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-08 A1: listShipments. The guard checks the permission; the service re-reads session,
 * permission and scope in one snapshot. Errors use the /shipments `OrderErrorFilter` envelope.
 */
@Controller('api/v1/shipments')
@ThrottleBucket('list')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ShipmentListController {
  constructor(@Inject(ShipmentListService) private readonly shipments: ShipmentListService) {}

  @Get()
  @RequirePermissions(SHIPMENT_LIST_PERMISSION)
  async list(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const { items, next_cursor, limit } = await this.shipments.list(actor, query);
    const body: ShipmentListResponse = {
      data: { items, next_cursor },
      meta: { correlation_id: req.correlationId || normalizeCorrelationId(), limit },
    };
    // res.end adds no ETag: a cached 304 could show a stale list.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
