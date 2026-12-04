import { Controller, Get, Inject, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { UsageStatementResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { BILLING_PERMISSION } from './billing.service';
import { UsageStatementService } from './usage-statement.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** FEAT-BIL-02 A1: getUsageStatement, with the FEAT-BIL-01 guards, filter and no-store writer (D8). */
@Controller('api/v1/billing')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class UsageStatementController {
  constructor(@Inject(UsageStatementService) private readonly usage: UsageStatementService) {}

  /** The guard checks the permission; the service re-reads it with the grants in one snapshot. */
  @Get('usage-statement')
  @RequirePermissions(BILLING_PERMISSION)
  async get(@Req() req: ShopRequest, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is refused before any shop read or query validation.
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const query = (req.query ?? {}) as Record<string, unknown>;
    const { data, total, page, page_size } = await this.usage.statement(
      { ...actor, merchantId: actor.merchantId },
      query
    );
    const body: UsageStatementResponse = { data, meta: { correlation_id, page, page_size, total } };
    // Written with res.end so Express adds no ETag; the statement is never cached.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
