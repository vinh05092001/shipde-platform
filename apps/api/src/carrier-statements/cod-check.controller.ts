import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Controller,
  Get,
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
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import type { StatementActor } from './carrier-statements.service';
import { CodCheckService, RUN_AUDIT_PERMISSION } from './cod-check.service';
import { CodFindingsService } from './cod-findings.service';

type CheckRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-AUD-02 A1: checkCarrierStatementCod; A2: listCarrierStatementCodFindings. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class CodCheckController {
  constructor(
    @Inject(CodCheckService) private readonly checks: CodCheckService,
    @Inject(CodFindingsService) private readonly findings: CodFindingsService
  ) {}

  /** 201 when this request ran the check, 200 with the stored results when it had already run. */
  @Post('imports/:id/cod-findings')
  @ThrottleBucket('finance-write')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async check(@Req() req: CheckRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.checks.run(actor, id, correlation_id);
    send(res, result.created ? 201 : 200, result.data, correlation_id);
  }

  /** D9–D12 (A2): one page of the stored results, nothing written. */
  @Get('imports/:id/cod-findings')
  @RequirePermissions(RUN_AUDIT_PERMISSION)
  async list(@Req() req: CheckRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, 200, await this.findings.list(actor, id, req.originalUrl), correlation_id);
  }
}

/** A session without its own shop is denied before the path id is looked at. */
function shopActor(req: CheckRequest): StatementActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as StatementActor;
}

/** Written with res.end so no ETag is added and no 304 can be answered. */
function send(res: Response, status: number, data: unknown, correlation_id: string) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}
