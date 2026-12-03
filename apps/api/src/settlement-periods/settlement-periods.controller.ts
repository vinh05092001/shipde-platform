import {
  Body,
  Controller,
  Get,
  Inject,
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

/** FEAT-BAT-01 A1: createAuditPeriod and listAuditPeriods (settlement periods). */
@Controller('api/v1/audit-periods')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(PeriodErrorFilter)
export class SettlementPeriodsController {
  constructor(
    @Inject(SettlementPeriodsService) private readonly periods: SettlementPeriodsService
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
  @RequirePermissions(PERIOD_PERMISSION)
  async create(@Req() req: PeriodRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.periods.create(actor, periodInput(body), correlation_id);
    const out: SettlementPeriodResponse = { data, meta: { correlation_id } };
    sendJson(res, 201, out);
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
