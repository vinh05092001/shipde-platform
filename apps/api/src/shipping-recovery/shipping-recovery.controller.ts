import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { ShipmentRecoveryEnvelope } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { ShipmentDraftErrorFilter } from '../shipment-drafts/shipment-draft-error.filter';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { ShippingRecoveryService } from './shipping-recovery.service';

type ShopRequest = IncomingMessage & {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-AVL-02 A1 getShipmentDraftRecovery. Same guards, permission, error envelope and no-store
 * writer as the FEAT-SHP-01 draft routes it sits beside (D1).
 */
@Controller('api/v1/shipment-drafts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ShipmentDraftErrorFilter)
export class ShippingRecoveryController {
  constructor(
    @Inject(ShippingRecoveryService) private readonly recovery: ShippingRecoveryService
  ) {}

  @Get(':id/recovery')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async get(@Req() req: ShopRequest, @Res() res: ServerResponse, @Param('id') id: string) {
    const actor = req.actorContext;
    // A session without a shop is refused before the id is looked at or any shop row is read.
    if (!req.merchantId || !actor?.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = correlationOf(req, res);
    const body: ShipmentRecoveryEnvelope = {
      data: await this.recovery.plan(actor, id),
      meta: { correlation_id },
    };
    sendJson(res, 200, body);
  }
}
