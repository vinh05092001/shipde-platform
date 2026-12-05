import {
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
  Param,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type {
  AuditDashboardFindingDetailResponse,
  AuditDashboardFindingsResponse,
  AuditDashboardResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { sendsQueryParameter } from '../cod-drill-down/cod-drill-down.controller';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { dashboardFindingsQuery, dashboardSummaryQuery } from './audit-dashboard-input';
import { dashboardQuery } from './audit-dashboard-view';
import { AuditDashboardFilter } from './audit-dashboard.filter';
import { AuditDashboardService, canReadAuditDashboard } from './audit-dashboard.service';

type DashboardRequest = {
  correlationId?: string;
  actorContext?: ActorContext;
  originalUrl?: string;
  url?: string;
};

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

function sendNoStore(res: Response, body: unknown): void {
  // Not cacheable; end() bypasses Express send(), so no ETag and never a 304.
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

function requireShopActor(req: DashboardRequest): ActorContext {
  const actor = req.actorContext;
  // The tenant comes only from the session; platform sessions without a shop are denied.
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor;
}

/** FEAT-DASH-03 A1/A2: getAuditDashboard, listAuditDashboardFindings, getAuditDashboardFinding. */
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
    const actor = requireShopActor(req);
    // Authorize before validating: the guard already ran, and the service re-checks in its snapshot.
    const query = dashboardSummaryQuery(raw, new Date());
    const data = await this.dashboard.summary(actor, query);
    const body: AuditDashboardResponse = {
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    sendNoStore(res, body);
  }

  @Get('findings')
  async listFindings(
    @Req() req: DashboardRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = requireShopActor(req);
    const query = dashboardFindingsQuery(raw, new Date());
    const data = await this.dashboard.listFindings(actor, query);
    const body: AuditDashboardFindingsResponse = {
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    sendNoStore(res, body);
  }

  @Get('findings/:id')
  async getFinding(
    @Req() req: DashboardRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = requireShopActor(req);
    if (Object.keys(raw).length > 0 || sendsQueryParameter(req.originalUrl ?? req.url ?? '')) {
      dashboardQuery({ query: '1' });
    }
    const data = await this.dashboard.getFinding(actor, id);
    const body: AuditDashboardFindingDetailResponse = {
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    sendNoStore(res, body);
  }
}
