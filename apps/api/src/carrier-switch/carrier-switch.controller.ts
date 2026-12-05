import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ShipmentCarrierSwitchEnvelope } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { CarrierSwitchService } from './carrier-switch.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-07 A1 getShipmentCarrierSwitch. Guards and the canonical envelope of the /shipments
 * routes (FEAT-TRK-04); the no-store writer of the shipment routes (D1).
 */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class CarrierSwitchController {
  constructor(@Inject(CarrierSwitchService) private readonly switches: CarrierSwitchService) {}

  @Get(':id/carrier-switch')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async get(@Req() req: ShopRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = req.actorContext;
    // A session without a shop is refused before the id is looked at or any shop row is read.
    if (!req.merchantId || !actor?.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = correlationOf(req, res);
    const body: ShipmentCarrierSwitchEnvelope = {
      data: await this.switches.plan(actor, id),
      meta: { correlation_id },
    };
    sendJson(res, 200, body);
  }
}
