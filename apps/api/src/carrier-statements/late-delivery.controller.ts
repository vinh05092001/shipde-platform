import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import type { StatementActor } from './carrier-statements.service';
import { referenceHours } from './late-delivery-rules';
import { LateDeliveryService, RUN_AUDIT_PERMISSION } from './late-delivery.service';

type CheckRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-AUD-06 A1: checkCarrierStatementLateDelivery. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class LateDeliveryController {
  constructor(@Inject(LateDeliveryService) private readonly checks: LateDeliveryService) {}

  /** 201 when this request ran the check, 200 with the stored results when it had already run. */
  @Post('imports/:id/late-delivery-findings')
  @ThrottleBucket('finance-write')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async check(@Req() req: CheckRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the path id or query is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const reference = referenceHours(req.originalUrl ?? req.url);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.checks.run(actor as StatementActor, id, reference, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}
