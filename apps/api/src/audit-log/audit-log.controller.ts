import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { AuditLogListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { AUDIT_VIEW_PERMISSION } from './audit-log-actor';
import { AuditLogErrorFilter } from './audit-log-error.filter';
import { parseAuditLogQuery } from './audit-log-query';
import { AuditLogService } from './audit-log.service';

type ShopRequest = {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-ADM-03 A1: listAuditLogs, the shop's immutable audit trail, newest first. */
@Controller('api/v1/audit-logs')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(AuditLogErrorFilter)
@RequirePermissions(AUDIT_VIEW_PERMISSION)
export class AuditLogController {
  constructor(@Inject(AuditLogService) private readonly audit: AuditLogService) {}

  @Get()
  async list(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    if (!req.merchantId || !actor?.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Yêu cầu phiên làm việc của cửa hàng');
    }
    const query = parseAuditLogQuery(raw);
    // The guard's actor is re-authorized against the session's shop inside the read (D3).
    const data = await this.audit.list({ ...actor, merchantId: req.merchantId }, query);
    const body: AuditLogListResponse = {
      success: true,
      data,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
    };
    // end() bypasses Express send(): no ETag, so If-None-Match can never produce a 304 (D6).
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
