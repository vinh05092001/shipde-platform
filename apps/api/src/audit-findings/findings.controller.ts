import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ShipmentFindingsResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { SessionGuard } from '../session/session.guard';
import { FINDINGS_PERMISSION, FindingsService } from './findings.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-AUD-07 A1: listShipmentFindings. The canonical /orders envelope filter is reused (D6). */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class FindingsController {
  constructor(@Inject(FindingsService) private readonly findings: FindingsService) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D1). */
  @Get(':id/findings')
  @RequirePermissions(FINDINGS_PERMISSION)
  async list(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    // The tenant comes only from the session; a session without a shop is denied before the id.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const data = await this.findings.read(actor, id);
    const body: ShipmentFindingsResponse = {
      data,
      meta: { correlation_id: req.correlationId || normalizeCorrelationId() },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could show stale findings.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
