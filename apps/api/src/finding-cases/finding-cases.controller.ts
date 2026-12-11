import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { FindingCase, FindingCaseResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CASE_PERMISSION } from './case-actor';
import { MONEY_PERMISSION, moneyLevelsInput } from './case-money';
import { TRANSITION_PERMISSION, transitionInput } from './case-transitions';
import { type MoneyBodyError, raiseMoneyBodyError } from './finding-case-guard';
import { FindingCasesService } from './finding-cases.service';

type ShopRequest = Request & {
  body?: unknown;
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
  caseMoneyBodyError?: MoneyBodyError;
};

/** A shop session only: a platform session without a shop is refused before any read. */
function shopActor(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

/** Written with res.end so Express adds no ETag: a cached 304 could show a stale case. */
function send(res: Response, status: number, data: FindingCase, correlation_id: string) {
  const body: FindingCaseResponse = { data, meta: { correlation_id } };
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * FEAT-CAS-01 A1: openFindingCase and getFindingCase; FEAT-CAS-02 A1: updateFindingCaseMoney;
 * FEAT-CAS-03 A1: transitionFindingCase.
 * The canonical /orders filter is reused.
 */
@Controller('api/v1/findings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class FindingCasesController {
  constructor(@Inject(FindingCasesService) private readonly cases: FindingCasesService) {}

  /** 201 when this request opened the case, 200 when the finding already had one (D2). */
  @Post(':id/case')
  @ThrottleBucket('finance-write')
  @RequirePermissions(CASE_PERMISSION)
  async open(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { created, view } = await this.cases.open(actor, id);
    send(res, created ? 201 : 200, view, correlation_id);
  }

  @Get(':id/case')
  @RequirePermissions(CASE_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.cases.read(actor, id), correlation_id);
  }

  /** FEAT-CAS-03: the body (read by the transition body parser) is validated after the guards. */
  @Post(':id/case/transitions')
  @ThrottleBucket('finance-write')
  @RequirePermissions(CASE_PERMISSION, TRANSITION_PERMISSION)
  async transition(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { from, to } = transitionInput(req.body);
    send(res, 200, await this.cases.transition(actor, id, from, to), correlation_id);
  }

  /**
   * FEAT-CAS-02 D4: the body (read by the finding case guard) is validated after authorization, so
   * a refused body (400/413) is raised only once the session, permission and shop checks passed.
   */
  @Patch(':id/case/money')
  @ThrottleBucket('finance-write')
  @RequirePermissions(CASE_PERMISSION, MONEY_PERMISSION)
  async money(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    raiseMoneyBodyError(req);
    const levels = moneyLevelsInput(req.body);
    send(res, 200, await this.cases.recordMoney(actor, id, levels), correlation_id);
  }
}
