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
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { AuditLogListResponse } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { SessionGuard } from '../session/session.guard';
import { SupportGrantGuard } from '../support-access/support-grant.guard';
import { AuditLogErrorFilter } from './audit-log-error.filter';
import { SupportAuditLogService } from './support-audit-log.service';

type OperatorRequest = { userId?: string; sessionId?: string; correlationId?: string };

/** FEAT-ADM-03 A3: listSupportAuditLogs, one shop's log for Ship Dễ support inside its consent. */
@Controller('api/v1/admin/shops')
// FEAT-SEC-02 C1: SupportGrantGuard admits, scopes and audits each request under the shop's grant.
@UseGuards(SessionGuard, SupportGrantGuard)
@UseFilters(AuditLogErrorFilter)
export class SupportAuditLogController {
  constructor(@Inject(SupportAuditLogService) private readonly audit: SupportAuditLogService) {}

  // D11.2: SessionGuard proves the session; the service re-reads it, the operator role and consent.
  @Get(':merchantId/audit-logs')
  async list(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Param('merchantId') merchantId: unknown,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const data = await this.audit.list(
      { userId, sessionId },
      { merchantId, raw, correlationId: correlation_id }
    );
    const body: AuditLogListResponse = { success: true, data, meta: { correlation_id } };
    // As A1 (D6): end() bypasses Express send(), so no ETag and never a 304.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
