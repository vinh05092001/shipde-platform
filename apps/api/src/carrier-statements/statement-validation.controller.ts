import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { StatementValidationService } from './statement-validation.service';
import { StatementValidationIssuesService } from './statement-validation-issues.service';

type StatementRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-IMP-02 A1: getCarrierStatementValidation; A2: listCarrierStatementValidationIssues.
 * Path and body guard: statement-read-guard.ts.
 */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class StatementValidationController {
  constructor(
    @Inject(StatementValidationService) private readonly validation: StatementValidationService,
    @Inject(StatementValidationIssuesService)
    private readonly issueLines: StatementValidationIssuesService
  ) {}

  @Get('imports/:import_id/validation')
  @RequirePermissions(IMPORT_PERMISSION)
  async report(
    @Req() req: StatementRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    send(req, res, await this.validation.report(shopActor(req), importId));
  }

  @Get('imports/:import_id/validation/issues')
  @RequirePermissions(IMPORT_PERMISSION)
  async issues(
    @Req() req: StatementRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor = shopActor(req);
    send(req, res, await this.issueLines.list(actor, importId, req.originalUrl));
  }
}

/** A session without its own shop is denied before the path id or any shop data is read. */
function shopActor(req: StatementRequest): StatementActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as StatementActor;
}

/** Written with res.end so no ETag is added and no 304 can be answered. */
function send(req: StatementRequest, res: Response, data: unknown) {
  const correlation_id = req.correlationId || normalizeCorrelationId();
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}
