import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ExpectedReturnListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { RETURN_PERMISSION, ReturnsService } from './returns.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-RET-01 A1: listExpectedReturns. The canonical /orders envelope filter is reused (D6). */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ReturnsController {
  constructor(@Inject(ReturnsService) private readonly returns: ReturnsService) {}

  /** The guard checks the permission; the service re-reads session, grants and scope (D4). */
  @Get('expected')
  @RequirePermissions(RETURN_PERMISSION)
  async expected(@Req() req: ShopRequest, @Res() res: Response) {
    // A session without its own shop is refused before any shop row or query key is read.
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { items, page, page_size, total } = await this.returns.list(actor, req.query);
    const body: ExpectedReturnListResponse = {
      data: items,
      meta: { correlation_id, page, page_size, total },
    };
    // Written with res.end so Express adds no ETag: a cached 304 could show a stale queue.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
