import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { CarrierCatalogRevisionListResponse } from '@shipde/contracts';
import { SessionGuard } from '../session/session.guard';
import { AdminCatalogExceptionFilter, sendJson } from './admin-catalog.filter';
import { AdminCatalogService, sessionInvalid } from './admin-catalog.service';

type OperatorRequest = Request & { correlationId?: string; userId?: string; sessionId?: string };

/** FEAT-ADM-01 A1: listAdminCarrierCatalogRevisions. */
@Controller('api/v1/admin/carrier-catalog')
@UseGuards(SessionGuard)
@UseFilters(AdminCatalogExceptionFilter)
export class AdminCatalogController {
  constructor(@Inject(AdminCatalogService) private readonly catalog: AdminCatalogService) {}

  // D1: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Get('revisions')
  async listRevisions(@Req() req: OperatorRequest, @Res() res: Response): Promise<void> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const { data, liveRevision, truncated } = await this.catalog.listRevisions({
      userId,
      sessionId,
    });
    const body: CarrierCatalogRevisionListResponse = {
      data,
      meta: { correlation_id, live_revision: liveRevision, truncated },
    };
    sendJson(res, 200, body);
  }
}
