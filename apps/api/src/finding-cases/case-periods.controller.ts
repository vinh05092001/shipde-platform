import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
  Inject,
  Param,
  Put,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { FindingCasePeriods, FindingCasePeriodsResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CASE_PERMISSION } from './case-actor';
import { CasePeriodsService } from './case-periods.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** A shop session only: a platform session without a shop is refused before any read. */
function shopActor(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

/** Written with res.end so Express adds no ETag: a cached 304 could show stale periods. */
function send(res: Response, status: number, data: FindingCasePeriods, correlation_id: string) {
  const body: FindingCasePeriodsResponse = { data, meta: { correlation_id } };
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * FEAT-CAS-04 A1: carryFindingCaseForward and listFindingCasePeriods. The canonical /orders filter
 * is reused; the period is validated by the service after the live authorization (D2).
 */
@Controller('api/v1/findings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class CasePeriodsController {
  constructor(@Inject(CasePeriodsService) private readonly periods: CasePeriodsService) {}

  /** 201 when this request linked the period, 200 when the case was already carried into it. */
  @Put(':id/case/periods/:period')
  @ThrottleBucket('finance-write')
  @RequirePermissions(CASE_PERMISSION)
  async carry(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Param('period') period: string
  ) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { created, view } = await this.periods.carry(actor, id, period);
    send(res, created ? 201 : 200, view, correlation_id);
  }

  @Get(':id/case/periods')
  @RequirePermissions(CASE_PERMISSION)
  async list(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.periods.list(actor, id), correlation_id);
  }
}
