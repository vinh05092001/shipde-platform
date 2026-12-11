import { ThrottleBucket } from '../throttle/throttle.policy';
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
import type { FindingCaseRecoveries, FindingCaseRecoveriesResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CASE_PERMISSION } from './case-actor';
import { RECOVERY_PERMISSION, recoveryInput } from './case-recoveries';
import { CaseRecoveriesService } from './case-recoveries.service';
import { TRANSITION_PERMISSION } from './case-transitions';
import { type MoneyBodyError, raiseMoneyBodyError } from './finding-case-guard';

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

/** Written with res.end so Express adds no ETag: a cached 304 could show stale installments. */
function send(res: Response, status: number, data: FindingCaseRecoveries, correlation_id: string) {
  const body: FindingCaseRecoveriesResponse = { data, meta: { correlation_id } };
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/**
 * FEAT-CAS-03 A2: recordFindingCaseRecovery and listFindingCaseRecoveries. The canonical /orders
 * filter is reused; the body is read by the finding case guard and raised after authorization.
 */
@Controller('api/v1/findings')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class CaseRecoveriesController {
  constructor(@Inject(CaseRecoveriesService) private readonly recoveries: CaseRecoveriesService) {}

  /** 201 when this request recorded the installment, 200 when it was already recorded (D19). */
  @Post(':id/case/recoveries')
  @ThrottleBucket('finance-write')
  @RequirePermissions(CASE_PERMISSION, TRANSITION_PERMISSION, RECOVERY_PERMISSION)
  async record(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    raiseMoneyBodyError(req);
    const input = recoveryInput(req.body);
    const { created, view } = await this.recoveries.record(actor, id, input);
    send(res, created ? 201 : 200, view, correlation_id);
  }

  @Get(':id/case/recoveries')
  @RequirePermissions(CASE_PERMISSION)
  async list(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.recoveries.list(actor, id), correlation_id);
  }
}
