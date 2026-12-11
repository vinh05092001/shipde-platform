import { ThrottleBucket } from '../throttle/throttle.policy';
import { Body, Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ShipmentLabelPrintResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { answerBodyError } from './label-print-body-parser';
import { LabelPrintService } from './label-print.service';
import { LABEL_PERMISSION } from './label.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-LBL-02 A1: printShipmentLabels. The canonical /orders envelope filter is reused. */
@Controller('api/v1/shipments/labels')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class LabelPrintController {
  constructor(@Inject(LabelPrintService) private readonly prints: LabelPrintService) {}

  /** The guard checks the permission; the service locks and re-reads it with the scope (D1). */
  @Post('print')
  @ThrottleBucket('bulk')
  @RequirePermissions(LABEL_PERMISSION)
  async print(@Req() req: ShopRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = req.actorContext;
    // The shop session is checked before the body is judged.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    // D1: a malformed or oversized body the reader recorded is answered only now, after 401/403.
    if (answerBodyError(req, res)) return;
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { items, printed_at } = await this.prints.print(actor, body, correlation_id);
    const payload: ShipmentLabelPrintResponse = {
      data: { items },
      meta: { correlation_id, printed_at },
    };
    // Written with res.end so Express adds no ETag; labels hold recipient data, never cached.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(payload));
  }
}
