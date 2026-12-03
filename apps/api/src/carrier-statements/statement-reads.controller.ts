import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import { IMPORT_PERMISSION, type StatementActor } from './carrier-statements.service';
import { StatementReadsService } from './statement-reads.service';

type ReadRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-IMP-04 A2: listCarrierStatementImports, getCarrierStatementImport and
 * listCarrierStatementImportLines. Path and body guard: statement-reads-guard.ts.
 */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class StatementReadsController {
  constructor(@Inject(StatementReadsService) private readonly reads: StatementReadsService) {}

  @Get('imports')
  @RequirePermissions(IMPORT_PERMISSION)
  async list(@Req() req: ReadRequest, @Res() res: Response) {
    const actor = shopActor(req);
    send(req, res, await this.reads.listImports(actor, req.originalUrl));
  }

  @Get('imports/:import_id')
  @RequirePermissions(IMPORT_PERMISSION)
  async one(@Req() req: ReadRequest, @Param('import_id') id: string, @Res() res: Response) {
    const actor = shopActor(req);
    send(req, res, await this.reads.getImport(actor, id, req.originalUrl));
  }

  @Get('imports/:import_id/lines')
  @RequirePermissions(IMPORT_PERMISSION)
  async lines(@Req() req: ReadRequest, @Param('import_id') id: string, @Res() res: Response) {
    const actor = shopActor(req);
    send(req, res, await this.reads.listLines(actor, id, req.originalUrl));
  }
}

/** A session without its own shop is denied before the path, the query or any shop data is read. */
function shopActor(req: ReadRequest): StatementActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as StatementActor;
}

/** Written with res.end so no ETag is added and no 304 can be answered. */
function send(req: ReadRequest, res: Response, data: unknown) {
  const correlation_id = req.correlationId || normalizeCorrelationId();
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}
