import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { BankStatementReadsService } from './bank-statement-reads.service';
import { BankStatementsExceptionFilter } from './bank-statements.filter';
import { IMPORT_PERMISSION, type BankActor } from './bank-statements.service';

type ReadRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * FEAT-IMP-05 A2: listBankStatementImports, getBankStatementImport and
 * listBankStatementImportLines. Path and body guard: bank-statement-reads-guard.ts.
 */
@Controller('api/v1/bank-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankStatementReadsController {
  constructor(
    @Inject(BankStatementReadsService) private readonly reads: BankStatementReadsService
  ) {}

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

/** D13: a session without its own shop is denied before the path, the query or any shop data. */
export function shopActor(req: ReadRequest): BankActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as BankActor;
}

/** D17: written with res.end so no ETag is added and no 304 can be answered. */
function send(req: ReadRequest, res: Response, data: unknown) {
  const correlation_id = req.correlationId || normalizeCorrelationId();
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}
