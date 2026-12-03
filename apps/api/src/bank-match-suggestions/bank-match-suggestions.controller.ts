import { Controller, Get, Inject, Param, Req, Res, UseFilters, UseGuards } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import {
  ALLOCATE_PERMISSION,
  BankMatchSuggestionsService,
  type SuggestionActor,
} from './bank-match-suggestions.service';

type SuggestionRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-BNK-02 A1: listBankMatchSuggestions. */
@Controller('api/v1/bank-statements/imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class BankMatchSuggestionsController {
  constructor(
    @Inject(BankMatchSuggestionsService) private readonly suggestions: BankMatchSuggestionsService
  ) {}

  /** 200 with suggestions to confirm; reading writes nothing and links nothing. */
  @Get(':import_id/match-suggestions')
  @RequirePermissions(ALLOCATE_PERMISSION)
  async list(
    @Req() req: SuggestionRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the import id is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.suggestions.list(actor as SuggestionActor, importId);
    // D10: written with res.end, so Express adds no ETag and never answers 304.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }
}
