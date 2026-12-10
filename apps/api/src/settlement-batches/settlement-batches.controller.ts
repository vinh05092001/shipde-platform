import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { SettlementBatch, SettlementBatchListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { periodBody } from '../settlement-periods/period-body-parser';
import { PeriodErrorFilter } from '../settlement-periods/period-error.filter';
import type { PeriodActor } from '../settlement-periods/settlement-periods.service';
import { sendJson } from '../shipment-drafts/shipment-draft-http';
import { bankMatchInput, batchInput, carrierTransferInput, listInput, pathId } from './batch-input';
import {
  BATCH_BANK_PERMISSION,
  BATCH_CARRIER_PERMISSION,
  BATCH_READ_PERMISSION,
  SettlementBatchesService,
} from './settlement-batches.service';

type BatchRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-BAT-02 A1: settlement batches of a period. Mounted under /audit-periods, so the period
 * body reader (FEAT-BAT-01 D7) reads every body sent here; each handler takes it through
 * `periodBody` only after the 403 check (D5), so a refused body is 400/413 only for a shop session.
 */
@Controller('api/v1/audit-periods/:periodId/settlement-batches')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class SettlementBatchesController {
  constructor(
    @Inject(SettlementBatchesService) private readonly batches: SettlementBatchesService
  ) {}

  /** The tenant comes only from the session; a session without a shop is 403 before any input. */
  private actor(req: BatchRequest): PeriodActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  private send(req: BatchRequest, res: Response, status: number, data: SettlementBatch) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    sendJson(res, status, { data, meta: { correlation_id } });
  }

  @Post()
  @ThrottleBucket('finance-write')
  @RequirePermissions(BATCH_CARRIER_PERMISSION)
  async create(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string
  ) {
    const actor = this.actor(req);
    const period = pathId(periodId);
    const input = batchInput(periodBody(req));
    const corr = req.correlationId || normalizeCorrelationId();
    this.send(req, res, 201, await this.batches.create(actor, period, input, corr));
  }

  @Post(':batchId/carrier-transfer')
  @ThrottleBucket('finance-write')
  @HttpCode(200)
  @RequirePermissions(BATCH_CARRIER_PERMISSION)
  async carrierTransfer(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string,
    @Param('batchId') batchId: string
  ) {
    const actor = this.actor(req);
    const [period, batch] = [pathId(periodId), pathId(batchId)];
    const { reported_on } = carrierTransferInput(periodBody(req));
    const corr = req.correlationId || normalizeCorrelationId();
    const data = await this.batches.reportTransfer(actor, period, batch, reported_on, corr);
    this.send(req, res, 200, data);
  }

  @Post(':batchId/bank-match')
  @ThrottleBucket('finance-write')
  @HttpCode(200)
  @RequirePermissions(BATCH_BANK_PERMISSION)
  async bankMatch(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string,
    @Param('batchId') batchId: string
  ) {
    const actor = this.actor(req);
    const [period, batch] = [pathId(periodId), pathId(batchId)];
    const { received_amount_vnd } = bankMatchInput(periodBody(req));
    const corr = req.correlationId || normalizeCorrelationId();
    const data = await this.batches.recordBankMatch(
      actor,
      period,
      batch,
      received_amount_vnd,
      corr
    );
    this.send(req, res, 200, data);
  }

  @Get()
  @RequirePermissions(BATCH_READ_PERMISSION)
  async list(
    @Req() req: BatchRequest,
    @Res() res: Response,
    @Param('periodId') periodId: string,
    @Query() query: unknown
  ) {
    const actor = this.actor(req);
    const period = pathId(periodId);
    periodBody(req);
    const q = listInput((query ?? {}) as Record<string, unknown>);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { data, totals } = await this.batches.list(actor, period, q);
    const out: SettlementBatchListResponse = {
      data,
      meta: { correlation_id, page: q.page, page_size: q.page_size },
      totals,
    };
    sendJson(res, 200, out);
  }
}
