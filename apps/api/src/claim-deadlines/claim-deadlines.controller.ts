import { Controller, Get, Inject, Query, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ClaimDeadlineResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { deadlineQuery } from './claim-deadline-input';
import { ClaimDeadlinesService, DEADLINE_PERMISSION } from './claim-deadlines.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-CLM-01 A1: getClaimDeadline. The canonical /orders envelope filter is reused (D7). */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimDeadlinesController {
  constructor(@Inject(ClaimDeadlinesService) private readonly deadlines: ClaimDeadlinesService) {}

  /** The guard checks the grant; a session without a shop is refused before the query is read. */
  @Get('deadline')
  @RequirePermissions(DEADLINE_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Query() query: unknown) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const q = deadlineQuery((query ?? {}) as Record<string, unknown>, new Date());
    const body: ClaimDeadlineResponse = {
      data: await this.deadlines.calculate(actor, q),
      meta: { correlation_id },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could hide a changed policy.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
