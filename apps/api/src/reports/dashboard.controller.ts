import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { RoleDashboardResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { DashboardService } from './dashboard.service';

type ShopRequest = Request & {
  userId?: string;
  merchantId?: string | null;
  sessionId?: string;
  correlationId?: string;
};

/**
 * D5 (review round 2): the session actor as SessionGuard resolved it, with no user or session read.
 * The shared PermissionsGuard reads the user and device session by id without a shop predicate, so
 * this route skips it; the service authorizes inside its snapshot with every read pinned to the
 * session's shop. A session without a shop is refused before any read.
 */
export function dashboardSessionActor(req: ShopRequest): ActorContext {
  const { userId, merchantId, sessionId } = req;
  if (typeof merchantId !== 'string' || !merchantId || typeof userId !== 'string' || !userId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return { userId, merchantId, sessionId };
}

/** FEAT-DASH-01 A1: getRoleDashboard. The canonical /orders envelope filter is reused (D6). */
@Controller('api/v1/reports')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(OrderErrorFilter)
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly dashboard: DashboardService) {}

  /** The service reads session, user, grants and scope in one shop-pinned snapshot (D4, D5). */
  @Get('dashboard')
  async read(@Req() req: ShopRequest, @Res() res: Response) {
    const actor = dashboardSessionActor(req);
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
