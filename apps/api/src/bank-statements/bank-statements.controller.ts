import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import {
  BankBodyError,
  readBankStatementBody,
  type BankBodyRequest,
} from './bank-statement-body-parser';
import { bankStatementInput } from './bank-statement-input';
import { BankStatementsExceptionFilter } from './bank-statements.filter';
import {
  BankStatementsService,
  IMPORT_PERMISSION,
  type BankActor,
} from './bank-statements.service';

type BankRequest = Request &
  BankBodyRequest & { correlationId?: string; actorContext?: ActorContext };

/** D4: the canonical 400/413 for a body that cannot be used; the submitted text is never echoed. */
async function readBody(req: BankRequest): Promise<unknown> {
  try {
    return await readBankStatementBody(req);
  } catch (error) {
    const tooLarge = error instanceof BankBodyError && error.code === 'TOO_LONG';
    const code = tooLarge ? 'TOO_LONG' : 'INVALID_JSON';
    const message = 'Nội dung yêu cầu không hợp lệ';
    throw new CanonicalApiException(
      tooLarge ? 413 : 400,
      tooLarge ? 'PAYLOAD_TOO_LARGE' : 'VALIDATION_ERROR',
      message,
      false,
      undefined,
      [{ field: 'body', code, message }]
    );
  }
}

/** FEAT-IMP-05 A1: importBankStatement. */
@Controller('api/v1/bank-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankStatementsController {
  constructor(@Inject(BankStatementsService) private readonly statements: BankStatementsService) {}

  /** 201 for a new import, 200 with the stored import when the same file was already imported. */
  @Post('imports')
  @ThrottleBucket('finance-write')
  @RequirePermissions(IMPORT_PERMISSION)
  async importStatement(@Req() req: BankRequest, @Res() res: Response) {
    const actor = req.actorContext;
    // D2: a session without its own shop is denied before the body is read.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const input = bankStatementInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.statements.importStatement(actor as BankActor, input, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}
