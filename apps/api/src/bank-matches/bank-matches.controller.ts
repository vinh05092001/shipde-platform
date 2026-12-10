import { ThrottleBucket } from '../throttle/throttle.policy';
import { Controller, Inject, Param, Post, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ALLOCATE_PERMISSION, BankMatchesService, type MatchActor } from './bank-matches.service';

type MatchRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-BNK-01 A1: runBankExactMatch. */
@Controller('api/v1/bank-statements/imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankMatchesController {
  constructor(@Inject(BankMatchesService) private readonly matches: BankMatchesService) {}

  /** 200 with the outcome of every eligible line; a re-run creates no second link. */
  @Post(':import_id/exact-matches')
  @ThrottleBucket('finance-write')
  @RequirePermissions(ALLOCATE_PERMISSION)
  async runExactMatch(
    @Req() req: MatchRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the import id is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.matches.runExactMatch(actor as MatchActor, importId, correlation_id);
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }
}
