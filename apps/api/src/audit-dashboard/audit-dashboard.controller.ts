import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { AuditDashboardResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { dashboardQuery } from './audit-dashboard-view';
import { AuditDashboardFilter } from './audit-dashboard.filter';
import { AUDIT_DASHBOARD_PERMISSION, AuditDashboardService } from './audit-dashboard.service';

type DashboardRequest = { correlationId?: string; actorContext?: ActorContext };

/** FEAT-DASH-03 A1: getAuditDashboard. */
@Controller('api/v1/audit-dashboard')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(AuditDashboardFilter)
@RequirePermissions(AUDIT_DASHBOARD_PERMISSION)
export class AuditDashboardController {
  constructor(@Inject(AuditDashboardService) private readonly dashboard: AuditDashboardService) {}

  @Get()
  async get(
    @Req() req: DashboardRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // The tenant comes only from the session; platform sessions without a shop are denied.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    // Authorize before validating: the guard already ran, and the service re-checks in its snapshot.
    dashboardQuery(raw);
    const data = await this.dashboard.summary(actor);
    const body: AuditDashboardResponse = {
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    // Not cacheable; end() bypasses Express send(), so no ETag and never a 304.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
