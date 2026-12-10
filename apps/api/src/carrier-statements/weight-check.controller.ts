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
import { RUN_AUDIT_PERMISSION, WeightCheckService } from './weight-check.service';

type CheckRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-AUD-04 A1: checkCarrierStatementWeight. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class WeightCheckController {
  constructor(@Inject(WeightCheckService) private readonly checks: WeightCheckService) {}

  /** 201 when this request ran the check, 200 with the stored results when it had already run. */
  @Post('imports/:id/weight-findings')
  @ThrottleBucket('finance-write')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async check(@Req() req: CheckRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the path id is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.checks.run(actor as StatementActor, id, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}
