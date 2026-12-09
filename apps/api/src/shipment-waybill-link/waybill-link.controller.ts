import {
  Body,
  Controller,
  Inject,
  Param,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { ShipmentDraftErrorFilter } from '../shipment-drafts/shipment-draft-error.filter';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { WaybillLinkService } from './waybill-link.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = IncomingMessage & {
  merchantId?: string | null;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-04 A1 linkShipmentWaybill. Same guards, permission (RBAC "Create/update shipment"),
 * error envelope and no-store writer as the FEAT-SHP-01 draft routes it sits beside (D7).
 */
@Controller('api/v1/shipment-drafts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ShipmentDraftErrorFilter)
export class WaybillLinkController {
  constructor(@Inject(WaybillLinkService) private readonly links: WaybillLinkService) {}

  @UseGuards(ShopLifecycleGuard)
  @Post(':id/waybill-link')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async link(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = req.actorContext;
    // A session without a shop is refused before the id or body is looked at or any shop row read.
    if (!req.merchantId || !actor?.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const cid = correlationOf(req, res);
    const outcome = await this.links.link(actor, id, body, cid);
    sendJson(res, outcome.status, outcome.body);
  }
}
