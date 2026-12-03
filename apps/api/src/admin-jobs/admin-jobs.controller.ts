import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { OutboxEventListResponse } from '@shipde/contracts';
import { SessionGuard } from '../session/session.guard';
import { AdminJobsExceptionFilter, sendJson } from './admin-jobs-exception.filter';
import { AdminJobsService, sessionInvalid } from './admin-jobs.service';

type OperatorRequest = Request & { correlationId?: string; userId?: string; sessionId?: string };

/** FEAT-ADM-02 A1: listAdminOutboxEvents. */
@Controller('api/v1/admin/jobs')
@UseGuards(SessionGuard)
@UseFilters(AdminJobsExceptionFilter)
export class AdminJobsController {
  constructor(@Inject(AdminJobsService) private readonly jobs: AdminJobsService) {}

  // D1: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Get('outbox-events')
  async listOutbox(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Query('status') status: unknown,
    @Query('page') page: unknown,
    @Query('page_size') pageSize: unknown
  ): Promise<void> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const raw = { status, page, page_size: pageSize };
    const { query, items, counts, total } = await this.jobs.listOutbox({ userId, sessionId }, raw);
    const body: OutboxEventListResponse = {
      data: items,
      meta: { correlation_id, ...query, total, counts },
    };
    sendJson(res, 200, body);
  }
}
