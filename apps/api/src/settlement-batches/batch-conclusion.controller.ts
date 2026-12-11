import {
  Controller,
  Get,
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
import { CanonicalApiException } from '../auth/auth.service';
import { BILLING_PERMISSION } from '../billing/billing.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { PeriodErrorFilter } from '../settlement-periods/period-error.filter';
import { sendJson } from '../shipment-drafts/shipment-draft-http';
import { ThrottleBucket } from '../throttle/throttle.policy';
import { BatchConclusionService } from './batch-conclusion.service';
import { pathId } from './batch-input';

type BatchRequest = Request & { actorContext?: ActorContext; correlationId?: string };

function actor(req: BatchRequest) {
  const a = req.actorContext;
  if (!a?.merchantId || !a.userId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return { ...a, merchantId: a.merchantId, userId: a.userId };
}

@Controller('api/v1/audit-periods/:periodId/settlement-batches/:batchId')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class BatchConclusionController {
  constructor(@Inject(BatchConclusionService) private readonly service: BatchConclusionService) {}

  @Get('conclusion')
  @RequirePermissions(BILLING_PERMISSION)
  async inspect(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') period: string,
    @Param('batchId') batch: string
  ) {
    const data = await this.service.inspect(actor(req), pathId(period), pathId(batch));
    sendJson(res, 200, {
      data,
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    });
  }

  @Post('conclusions/:importId')
  @ThrottleBucket('finance-write')
  @RequirePermissions(BILLING_PERMISSION)
  async conclude(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') period: string,
    @Param('batchId') batch: string,
    @Param('importId') revision: string
  ) {
    const a = actor(req);
    if (
      (req.headers['content-length'] && req.headers['content-length'] !== '0') ||
      req.headers['transfer-encoding']
    )
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Không gửi nội dung khi kết luận');
    const result = await this.service.conclude(a, pathId(period), pathId(batch), pathId(revision));
    sendJson(res, result.created ? 201 : 200, {
      data: result.data,
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    });
  }
}
