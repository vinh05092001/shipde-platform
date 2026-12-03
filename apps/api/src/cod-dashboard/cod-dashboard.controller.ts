import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CodDashboardResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { COD_LEDGER_PERMISSION } from '../cod-ledger/cod-ledger.service';
import { CodLedgerFilter } from '../cod-ledger/cod-ledger.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { dashboardQuery } from './cod-dashboard-input';
import { CodDashboardService } from './cod-dashboard.service';

type DashboardRequest = { correlationId?: string; actorContext?: ActorContext };

/** FEAT-DASH-04 A1: getCodDashboard. The COD ledger's guards, permission and filter apply (D2, D8). */
@Controller('api/v1/cod-ledger/dashboard')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CodLedgerFilter)
@RequirePermissions(COD_LEDGER_PERMISSION)
export class CodDashboardController {
  constructor(@Inject(CodDashboardService) private readonly dashboard: CodDashboardService) {}

  @Get()
  async read(
    @Req() req: DashboardRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // The tenant comes only from the session; a session without a shop is refused before any input.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const query = dashboardQuery(raw, new Date());
    const data = await this.dashboard.read(actor, query);
    const body: CodDashboardResponse = {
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
