import {
  Body,
  Controller,
  Headers,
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
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CANCEL_PERMISSION } from './cancel-input';
import { ShipmentCancelService } from './shipment-cancel.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-06 A1: confirmed cancel of one shipment. A shop session and shipment:cancel_redeliver come
 * first (guards, then the shop-session 403), before the path id, key or body is looked at; the
 * service re-checks permission and scope in its own transaction (D2).
 */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ShipmentCancelController {
  constructor(@Inject(ShipmentCancelService) private readonly commands: ShipmentCancelService) {}

  @UseGuards(ShopLifecycleGuard)
  @Post(':id/cancel')
  @RequirePermissions(CANCEL_PERMISSION)
  async cancel(
    @Req() req: ShopRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.commands.cancel(actor, id, body, key, correlation_id);
    // Written with res.end so Express adds no ETag; a command result is never cached.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(result));
  }
}
