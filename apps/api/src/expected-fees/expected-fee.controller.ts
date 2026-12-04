import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ShipmentExpectedFeeResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ExpectedFeeService, RUN_AUDIT_PERMISSION } from './expected-fee.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-AUD-01 A1: getShipmentExpectedFee. The canonical /orders envelope filter is reused (D9). */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ExpectedFeeController {
  constructor(@Inject(ExpectedFeeService) private readonly fees: ExpectedFeeService) {}

  /** The guard checks one permission; the service re-reads session, both permissions and scope. */
  @Get(':id/expected-fee')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.fees.read(actor, id, correlation_id);
    const body: ShipmentExpectedFeeResponse = {
      data: view,
      meta: { correlation_id, evaluated_at },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could show an outdated rate.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
