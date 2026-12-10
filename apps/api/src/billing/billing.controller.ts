import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { BillableEventsRecordResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { BILLING_PERMISSION, BillingService } from './billing.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-BIL-01 A1: recordBillableEvents. The canonical /orders envelope filter is reused (D8). */
@Controller('api/v1/billing')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class BillingController {
  constructor(@Inject(BillingService) private readonly billing: BillingService) {}

  /** The guard checks the permission; the service re-checks it under row locks (D5). */
  @Post('carrier-statements/:id/billable-events')
  @ThrottleBucket('finance-write')
  @RequirePermissions(BILLING_PERMISSION)
  async record(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    // A session without its own shop is refused before any shop read or id validation.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.billing.record(
      { ...actor, merchantId: actor.merchantId, userId: actor.userId },
      id,
      correlation_id
    );
    const body: BillableEventsRecordResponse = { data, meta: { correlation_id } };
    // Written with res.end so Express adds no ETag; the result is never cached.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
