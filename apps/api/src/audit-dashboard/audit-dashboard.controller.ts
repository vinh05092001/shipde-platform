import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { AuditDashboardResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { dashboardQuery } from './audit-dashboard-view';
import { AuditDashboardFilter } from './audit-dashboard.filter';
import { AuditDashboardService, canReadAuditDashboard } from './audit-dashboard.service';

type DashboardRequest = { correlationId?: string; actorContext?: ActorContext };

/**
 * D2: PermissionsGuard requires every listed grant; this route needs either the audit action grant
 * or the view-only grant (RBAC matrix "Run/review audit": Ops manager V). Same 403 as that guard.
 */
@Injectable()
export class AuditDashboardGuard implements CanActivate {
  constructor(@Inject(RbacService) private readonly rbac: RbacService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    this.rbac.assertPlatformSeedReady();
    const req = context.switchToHttp().getRequest();
    const actor = await this.rbac.resolveActorFromSession(req);
    if (!canReadAuditDashboard(new Set(await this.rbac.getActorPermissions(actor)))) {
      throw new CanonicalApiException(
        403,
        'FORBIDDEN',
        'Bạn không có quyền thực hiện thao tác này',
        false,
        'Vui lòng liên hệ Chủ Shop để được cấp quyền'
      );
    }
    req.actorContext = actor;
    return true;
  }
}

/** FEAT-DASH-03 A1: getAuditDashboard. */
@Controller('api/v1/audit-dashboard')
@UseGuards(RbacSeedGuard, SessionGuard, AuditDashboardGuard)
@UseFilters(AuditDashboardFilter)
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
