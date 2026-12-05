import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ExceptionOutcomesResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ExceptionOutcomesService, OUTCOME_PERMISSION } from './exception-outcomes.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-EXC-05 A1: getExceptionOutcomes. The canonical /orders envelope filter is reused (D7). */
@Controller('api/v1/reports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ExceptionOutcomesController {
  constructor(
    @Inject(ExceptionOutcomesService) private readonly outcomes: ExceptionOutcomesService
  ) {}

  /** A shopless session is refused before the query string is read (D6). */
  @Get('exception-outcomes')
  @RequirePermissions(OUTCOME_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { data, evaluated_at } = await this.outcomes.read(actor, req.originalUrl ?? req.url);
    const body: ExceptionOutcomesResponse = { data, meta: { correlation_id, evaluated_at } };
    // Written with res.end so Express adds no ETag (no 304 with stale numbers).
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
