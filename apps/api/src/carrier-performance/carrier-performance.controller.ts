import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierPerformanceResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierPerformanceService, PERFORMANCE_PERMISSION } from './carrier-performance.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-DASH-02 A1: getCarrierPerformance. The canonical /orders envelope filter is reused (D7). */
@Controller('api/v1/reports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class CarrierPerformanceController {
  constructor(
    @Inject(CarrierPerformanceService) private readonly performance: CarrierPerformanceService
  ) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D6). */
  @Get('carrier-performance')
  @RequirePermissions(PERFORMANCE_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without a shop is refused before any parameter or shop row is looked at.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.performance.read(actor, req.query);
    const body: CarrierPerformanceResponse = { data: view, meta: { correlation_id, evaluated_at } };
    // Written with res.end so Express adds no ETag: a cached 304 could show stale figures.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
