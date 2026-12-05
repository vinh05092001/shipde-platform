import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { TrackingUnmappedStatusListResponse } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { SessionGuard } from '../session/session.guard';
import { TrackingStatusMappingFilter } from './tracking-status-mapping.filter';
import { UnmappedQueueService } from './unmapped-queue.service';

type OperatorRequest = { correlationId?: string; userId?: string; sessionId?: string };

/** FEAT-TRK-03 A3: platform operators read the unmapped carrier status queue (D14–D17). */
@Controller('api/v1/admin/tracking-status-mappings')
@UseGuards(SessionGuard)
@UseFilters(TrackingStatusMappingFilter)
export class UnmappedQueueController {
  constructor(@Inject(UnmappedQueueService) private readonly queue: UnmappedQueueService) {}

  // D14: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Get('unmapped-statuses')
  async list(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const { query, total, items } = await this.queue.list({ userId, sessionId }, raw);
    const body: TrackingUnmappedStatusListResponse = {
      data: items,
      meta: {
        correlation_id,
        carrier_code: query.carrierCode,
        page: query.page,
        page_size: query.pageSize,
        total,
      },
    };
    // D17: not cacheable; end() bypasses Express send(), so no ETag is generated.
    res
      .status(200)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify(body));
  }
}
