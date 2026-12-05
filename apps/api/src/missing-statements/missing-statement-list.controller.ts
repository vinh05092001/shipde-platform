import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { MissingStatementListResponse } from '@shipde/contracts';
import { AuditDashboardGuard } from '../audit-dashboard/audit-dashboard.controller';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacSeedGuard } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { SettlementPoliciesExceptionFilter } from '../settlement-policies/settlement-policies.filter';
import { listInput } from '../settlement-policies/settlement-policy-input';
import { MissingStatementListService } from './missing-statement-list.service';

type ListRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-MIS-01 A2: listMissingStatements. The FEAT-DASH-03 guard admits either audit grant (D11);
 * the service re-checks session, permission and grants in its own snapshot.
 */
@Controller('api/v1/missing-statements')
@UseGuards(RbacSeedGuard, SessionGuard, AuditDashboardGuard)
@UseFilters(SettlementPoliciesExceptionFilter)
export class MissingStatementListController {
  constructor(
    @Inject(MissingStatementListService) private readonly service: MissingStatementListService
  ) {}

  @Get()
  async list(
    @Req() req: ListRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ): Promise<void> {
    const actor = req.actorContext;
    // The tenant comes only from the session; platform sessions without a shop are denied.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const q = listInput(query);
    const { items, has_more } = await this.service.list(actor, q);
    const body: MissingStatementListResponse = {
      data: items,
      meta: {
        correlation_id: req.correlationId || normalizeCorrelationId(),
        page: q.page,
        page_size: q.page_size,
        has_more,
      },
    };
    // Not cacheable; end() bypasses Express send(), so no ETag and never a 304 (D13).
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
