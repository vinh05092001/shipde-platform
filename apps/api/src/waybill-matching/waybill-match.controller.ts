import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { WaybillMatchResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { matchQuery, rawQuery } from './waybill-match';
import { MATCH_PERMISSION, WaybillMatchService } from './waybill-match.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-MAT-01 A1: matchWaybill. The canonical /orders envelope filter is reused (D7). */
@Controller('api/v1/waybill-matches')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class WaybillMatchController {
  constructor(@Inject(WaybillMatchService) private readonly matches: WaybillMatchService) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D5). */
  @Get()
  @RequirePermissions(MATCH_PERMISSION)
  async match(@Req() req: ShopRequest, @Res() res: Response) {
    // A shop session is checked before any query value is looked at. The query is read from the raw
    // target: Express's parser drops every pair past its 1000-parameter limit (D3).
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.matches.match(
      actor,
      matchQuery(rawQuery(req.originalUrl ?? req.url ?? ''))
    );
    const body: WaybillMatchResponse = { data, meta: { correlation_id } };
    // Written with res.end so Express adds no ETag: a cached 304 could replay a stale match.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
