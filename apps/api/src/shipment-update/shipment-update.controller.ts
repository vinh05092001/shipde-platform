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
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { ShipmentDraftErrorFilter } from '../shipment-drafts/shipment-draft-error.filter';
import { correlationOf, sendJson } from '../shipment-drafts/shipment-draft-http';
import { ShipmentUpdateService } from './shipment-update.service';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = IncomingMessage & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/**
 * FEAT-SHP-05 update of a created shipment (addressed by its draft id). A shop session and shipment:create_update ("Create/update
 * shipment" in the RBAC matrix) come first, before the path id, key or body is looked at.
 */
@Controller('api/v1/shipment-drafts')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ShipmentDraftErrorFilter)
export class ShipmentUpdateController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ShipmentUpdateService) private readonly updates: ShipmentUpdateService
  ) {}

  @UseGuards(ShopLifecycleGuard)
  @Post(':id/update')
  @RequirePermissions(SHIPMENT_DRAFT_PERMISSION)
  async update(
    @Req() req: ShopRequest,
    @Res() res: ServerResponse,
    @Param('id') id: string,
    @Body() body: unknown,
    @Headers('idempotency-key') key: unknown
  ) {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || actor.merchantId !== req.merchantId || actor.role === 'PLATFORM_ADMIN')
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const cid = correlationOf(req, res);
    sendJson(res, 200, await this.updates.update(actor, id, body, key, cid));
  }
}
