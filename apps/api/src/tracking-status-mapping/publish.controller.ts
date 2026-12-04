import { Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { TrackingStatusMappingVersionPublishResponse } from '@shipde/contracts';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { SessionGuard } from '../session/session.guard';
import type { PublishBodyRequest } from './publish-body';
import { StatusMappingPublishService } from './publish.service';
import { TrackingStatusMappingFilter } from './tracking-status-mapping.filter';

type OperatorRequest = Pick<PublishBodyRequest, 'mappingPublish'> & {
  correlationId?: string;
  userId?: string;
  sessionId?: string;
};

/** FEAT-TRK-03 A2: platform operators publish a carrier's status mapping version (D9–D12). */
@Controller('api/v1/admin/tracking-status-mappings')
@UseGuards(SessionGuard)
@UseFilters(TrackingStatusMappingFilter)
export class StatusMappingPublishController {
  constructor(
    @Inject(StatusMappingPublishService) private readonly publisher: StatusMappingPublishService
  ) {}

  // D9: SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Post('versions')
  async publish(@Req() req: OperatorRequest, @Res() res: Response): Promise<void> {
    const correlation_id = normalizeCorrelationId(req.correlationId);
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const data = await this.publisher.publish(
      { userId, sessionId },
      req.mappingPublish,
      correlation_id
    );
    const body: TrackingStatusMappingVersionPublishResponse = { data, meta: { correlation_id } };
    // D12: not cacheable; end() bypasses Express send(), so no ETag is generated.
    res
      .status(201)
      .set('Cache-Control', 'private, no-store')
      .type('application/json')
      .end(JSON.stringify(body));
  }
}
