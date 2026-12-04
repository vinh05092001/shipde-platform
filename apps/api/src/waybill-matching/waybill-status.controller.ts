import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { WaybillProcessingStatusResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { STATUS_QUERY_KEYS, matchQuery, rawQuery } from './waybill-match';
import { BODY_NOT_ALLOWED, hasRejectedBody } from './waybill-match-body-guard';
import { MATCH_PERMISSION } from './waybill-match.service';
import { WaybillStatusService } from './waybill-status.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-MAT-04 A1: getWaybillProcessingStatus, with the FEAT-MAT-01 guards, filter and query. */
@Controller('api/v1/waybill-processing-statuses')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class WaybillStatusController {
  constructor(@Inject(WaybillStatusService) private readonly statuses: WaybillStatusService) {}

  @Get()
  @RequirePermissions(MATCH_PERMISSION)
  async status(@Req() req: ShopRequest, @Res() res: Response) {
    // A shop session is checked before any query value is looked at. The query is read from the raw
    // target: Express's parser drops every pair past its 1000-parameter limit (D3).
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // D6: a body the pre-routing guard drained unread is refused only now, after 401/403.
    if (hasRejectedBody(req))
      throw new CanonicalApiException(
        400,
        BODY_NOT_ALLOWED.code,
        BODY_NOT_ALLOWED.message,
        false,
        undefined,
        [{ ...BODY_NOT_ALLOWED.field }]
      );
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.statuses.status(
      actor,
      matchQuery(rawQuery(req.originalUrl ?? req.url ?? ''), STATUS_QUERY_KEYS)
    );
    const body: WaybillProcessingStatusResponse = { data, meta: { correlation_id } };
    // Written with res.end so Express adds no ETag: a cached 304 could replay a stale status.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
