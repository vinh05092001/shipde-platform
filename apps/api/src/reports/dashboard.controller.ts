import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { RoleDashboardResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { DASHBOARD_PERMISSION, DashboardService } from './dashboard.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-DASH-01 A1: getRoleDashboard. The canonical /orders envelope filter is reused (D6). */
@Controller('api/v1/reports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D4). */
  @Get('dashboard')
  @RequirePermissions(DASHBOARD_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.dashboard.read(actor);
    const body: RoleDashboardResponse = { data: view, meta: { correlation_id, evaluated_at } };
    // Written with res.end so Express adds no ETag: a cached 304 could show yesterday's counts.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
