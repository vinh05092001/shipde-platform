import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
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
import type { SettlementPeriodListResponse, SettlementPeriodResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { sendJson } from '../shipment-drafts/shipment-draft-http';
import { recordedPeriodBodyProblem } from './period-body-parser';
import { listInput, periodInput } from './period-input';
import { PeriodErrorFilter } from './period-error.filter';
import { closeCommand, reopenCommand, type TransitionCommand } from './period-transition-input';
import { PeriodTransitionsService, REOPEN_PERMISSION } from './period-transitions.service';
import {
  PERIOD_PERMISSION,
  SettlementPeriodsService,
  type PeriodActor,
} from './settlement-periods.service';

type PeriodRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-BAT-01 A1: createAuditPeriod and listAuditPeriods (settlement periods).
 * FEAT-BAT-03 A1: closeAuditPeriod and reopenAuditPeriod.
 */
@Controller('api/v1/audit-periods')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class SettlementPeriodsController {
  constructor(
    @Inject(SettlementPeriodsService) private readonly periods: SettlementPeriodsService,
    @Inject(PeriodTransitionsService) private readonly transitions: PeriodTransitionsService
  ) {}

  /**
   * The tenant comes only from the session actor. A session without a shop is denied before the
   * body or query is looked at; only then is a body problem the reader recorded raised (D7).
   */
  private actor(req: PeriodRequest): PeriodActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const bodyProblem = recordedPeriodBodyProblem(req);
    if (bodyProblem) throw bodyProblem;
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  @Post()
  @ThrottleBucket('finance-write')
  @RequirePermissions(PERIOD_PERMISSION)
  async create(@Req() req: PeriodRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.periods.create(actor, periodInput(body), correlation_id);
    const out: SettlementPeriodResponse = { data, meta: { correlation_id } };
    sendJson(res, 201, out);
  }

  /** FEAT-BAT-03 D2: closing is part of running the audit. */
  @Post(':id/close')
  @ThrottleBucket('finance-write')
  @HttpCode(200)
  @RequirePermissions(PERIOD_PERMISSION)
  async close(@Req() req: PeriodRequest, @Res() res: Response, @Param('id') id: unknown) {
    const actor = this.actor(req);
    await this.transition(
      req,
      res,
      actor,
      closeCommand(id, req.headers['idempotency-key'], req.body)
    );
  }

  /** FEAT-BAT-03 D3: reopening needs the finance approver grant and a reason. */
  @Post(':id/reopen')
  @ThrottleBucket('finance-write')
  @HttpCode(200)
  @RequirePermissions(REOPEN_PERMISSION)
  async reopen(@Req() req: PeriodRequest, @Res() res: Response, @Param('id') id: unknown) {
    const actor = this.actor(req);
    await this.transition(
      req,
      res,
      actor,
      reopenCommand(id, req.headers['idempotency-key'], req.body)
    );
  }

  private async transition(
    req: PeriodRequest,
    res: Response,
    actor: PeriodActor,
    cmd: TransitionCommand
  ) {
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const period = await this.transitions.apply(actor, cmd, correlation_id);
    const out: SettlementPeriodResponse = { data: period, meta: { correlation_id } };
    sendJson(res, 200, out);
  }

  @Get()
  @RequirePermissions(PERIOD_PERMISSION)
  async list(@Req() req: PeriodRequest, @Res() res: Response, @Query() query: unknown) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const q = listInput((query ?? {}) as Record<string, unknown>);
    const data = await this.periods.list(actor, q);
    const out: SettlementPeriodListResponse = {
      data,
      meta: { correlation_id, page: q.page, page_size: q.page_size },
    };
    sendJson(res, 200, out);
  }
}
