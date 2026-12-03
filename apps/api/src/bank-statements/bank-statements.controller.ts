import { Body, Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { bankStatementInput } from './bank-statement-input';
import { BankStatementsExceptionFilter } from './bank-statements.filter';
import {
  BankStatementsService,
  IMPORT_PERMISSION,
  type BankActor,
} from './bank-statements.service';

type BankRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-IMP-05 A1: importBankStatement. */
@Controller('api/v1/bank-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankStatementsController {
  constructor(@Inject(BankStatementsService) private readonly statements: BankStatementsService) {}

  /** 201 for a new import, 200 with the stored import when the same file was already imported. */
  @Post('imports')
  @RequirePermissions(IMPORT_PERMISSION)
  async importStatement(@Req() req: BankRequest, @Body() body: unknown, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the body is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = bankStatementInput(body);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.statements.importStatement(actor as BankActor, input, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}
