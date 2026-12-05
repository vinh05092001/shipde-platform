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
import type { SettlementLineDrillDownResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { sendsQueryParameter } from '../cod-drill-down/cod-drill-down.controller';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { pathId } from '../settlement-batches/batch-input';
import { BATCH_READ_PERMISSION } from '../settlement-batches/settlement-batches.service';
import { periodBody } from '../settlement-periods/period-body-parser';
import { PeriodErrorFilter } from '../settlement-periods/period-error.filter';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { sendJson } from '../shipment-drafts/shipment-draft-http';
import { BatchDrillDownService } from './batch-drill-down.service';

type DrillRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-REP-01 A2: getSettlementLineDrillDown. Mounted under /audit-periods, so the period body
 * reader rewrites an undecodable id and drains any body (D14); a recorded body problem is raised
 * only after the 403 shop check, as in the batch waybill list.
 */
@Controller('api/v1/audit-periods/:periodId/settlement-batches/:batchId/waybills')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class BatchDrillDownController {
  constructor(@Inject(BatchDrillDownService) private readonly drill: BatchDrillDownService) {}

  @Get(':lineId/drill-down')
  @RequirePermissions(BATCH_READ_PERMISSION)
  async get(
    @Req() req: DrillRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string,
    @Param('batchId') batchId: string,
    @Param('lineId') lineId: string,
    @Query() query: unknown
  ): Promise<void> {
    const ctx = req.actorContext;
    // D10: the tenant comes only from the session; no shop is 403 before any input is judged.
    if (!ctx?.merchantId || !ctx.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const actor: PeriodActor = { ...ctx, merchantId: ctx.merchantId, userId: ctx.userId };
    const ids = [pathId(periodId), pathId(batchId), pathId(lineId)] as const;
    periodBody(req);
    // D14: the operation takes no query parameter; names and values are never echoed.
    const parsed = (query ?? {}) as Record<string, unknown>;
    if (Object.keys(parsed).length > 0 || sendsQueryParameter(req.originalUrl ?? req.url ?? ''))
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Tham số không hợp lệ',
        false,
        undefined,
        [{ field: 'query', code: 'UNKNOWN_FIELD', message: 'Kiểm tra trường này' }]
      );
    const out: SettlementLineDrillDownResponse = {
      data: await this.drill.drill(actor, ...ids),
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    };
    sendJson(res, 200, out);
  }
}
