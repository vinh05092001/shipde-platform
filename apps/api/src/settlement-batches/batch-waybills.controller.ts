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
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { SettlementBatchWaybillListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { periodBody } from '../settlement-periods/period-body-parser';
import { PeriodErrorFilter } from '../settlement-periods/period-error.filter';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { sendJson } from '../shipment-drafts/shipment-draft-http';
import { listInput, pathId } from './batch-input';
import { BatchWaybillsService } from './batch-waybills.service';
import { BATCH_READ_PERMISSION } from './settlement-batches.service';

type WaybillRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-BAT-01 A3: member waybills of one settlement batch. Mounted under /audit-periods, so the
 * period body reader (D7) drains any body; a recorded body problem is raised only after the 403
 * shop check, like the batch list.
 */
@Controller('api/v1/audit-periods/:periodId/settlement-batches/:batchId/waybills')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class BatchWaybillsController {
  constructor(@Inject(BatchWaybillsService) private readonly lines: BatchWaybillsService) {}

  @Get()
  @RequirePermissions(BATCH_READ_PERMISSION)
  async list(
    @Req() req: WaybillRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string,
    @Param('batchId') batchId: string,
    @Query() query: unknown
  ) {
    const ctx = req.actorContext;
    // D18: the tenant comes only from the session; no shop is 403 before any input is judged.
    if (!ctx?.merchantId || !ctx.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const actor: PeriodActor = { ...ctx, merchantId: ctx.merchantId, userId: ctx.userId };
    const [period, batch] = [pathId(periodId), pathId(batchId)];
    periodBody(req);
    const q = listInput((query ?? {}) as Record<string, unknown>);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { data, totals } = await this.lines.list(actor, period, batch, q);
    const out: SettlementBatchWaybillListResponse = {
      data,
      totals,
      meta: { correlation_id, page: q.page, page_size: q.page_size },
    };
    sendJson(res, 200, out);
  }
}
