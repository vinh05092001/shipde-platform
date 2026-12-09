import {
  Controller,
  Get,
  Inject,
  Param,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type {
  ShipmentTrackingEventPageResponse,
  ShipmentTrackingResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { TRACK_PERMISSION, TrackingService } from './tracking.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * Written with res.end so Express adds no ETag: a cached 304 could show a stale timeline (D7).
 */
function send(res: Response, body: ShipmentTrackingResponse | ShipmentTrackingEventPageResponse) {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** A shop session whose actor matches the request tenant, before any input is looked at. */
function shopActor(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

/**
 * FEAT-TRK-04: getTracking (A1), getTrackingByWaybill and listTrackingEvents (A2). The canonical
 * /orders envelope filter is reused (D7). The guard checks the permission; the service re-reads
 * session, grants and scope in one snapshot (D5).
 */
@Controller('api/v1')
@ThrottleBucket('list')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class TrackingController {
  constructor(@Inject(TrackingService) private readonly tracking: TrackingService) {}

  @Get('shipments/:id/tracking')
  @RequirePermissions(TRACK_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.tracking.read(actor, id, correlation_id);
    send(res, { data: view, meta: { correlation_id, evaluated_at } });
  }

  /** A2 D8: the same timeline found by the shop's waybill code, optionally for one carrier. */
  @Get('tracking/waybills/:waybill')
  @RequirePermissions(TRACK_PERMISSION)
  async readByWaybill(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Param('waybill') waybill: string,
    @Query() query: Record<string, unknown>
  ) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.tracking.readByWaybill(
      actor,
      waybill,
      query.carrier,
      correlation_id
    );
    send(res, { data: view, meta: { correlation_id, evaluated_at } });
  }

  /** A2 D9: older events after a cursor, newest first. */
  @Get('shipments/:id/tracking/events')
  @RequirePermissions(TRACK_PERMISSION)
  async events(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Query() query: Record<string, unknown>
  ) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { data, page_size } = await this.tracking.readEvents(actor, id, query, correlation_id);
    send(res, { data, meta: { correlation_id, page_size } });
  }
}
