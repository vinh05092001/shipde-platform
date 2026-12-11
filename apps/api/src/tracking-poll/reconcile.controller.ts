import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  HttpCode,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { TrackingReconciliationResponse } from '@shipde/contracts';
import { sendJson } from '../admin-jobs/admin-jobs-exception.filter';
import { sessionInvalid } from '../admin-jobs/admin-jobs.service';
import { SessionGuard } from '../session/session.guard';
import { TrackingReconcileExceptionFilter } from './reconcile-exception.filter';
import { TrackingReconcileService } from './reconcile.service';

type OperatorRequest = Request & { correlationId?: string; userId?: string; sessionId?: string };

/** FEAT-TRK-02 A2b: reconcileShopTracking, for Ship Dễ platform operators only (D14). */
@Controller('api/v1/admin/shops')
@UseGuards(SessionGuard)
@UseFilters(TrackingReconcileExceptionFilter)
export class TrackingReconcileController {
  constructor(
    @Inject(TrackingReconcileService) private readonly service: TrackingReconcileService
  ) {}

  // SessionGuard proves the session; the service re-reads it and the PLATFORM_ADMIN role.
  @Post(':merchantId/tracking-reconciliation')
  @ThrottleBucket('bulk')
  @HttpCode(200)
  async reconcile(
    @Req() req: OperatorRequest,
    @Res() res: Response,
    @Param('merchantId') merchantId: unknown
  ): Promise<void> {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { userId, sessionId } = req;
    if (!userId || !sessionId) throw sessionInvalid();
    const data = await this.service.reconcile(
      { userId, sessionId },
      { merchantId, correlationId: correlation_id }
    );
    const body: TrackingReconciliationResponse = { data, meta: { correlation_id } };
    sendJson(res, 200, body);
  }
}
