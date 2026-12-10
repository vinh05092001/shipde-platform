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
import type { AllocationActor } from '../bank-allocations/allocation-scope';
import { BankBodyError, type BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import {
  ALLOCATE_PERMISSION,
  BankMatchSuggestionsService,
  type SuggestionActor,
} from './bank-match-suggestions.service';
import { readDecisionBody } from './decision-body-parser';
import { decisionInput } from './decision-input';
import { SuggestionDecisionService } from './decision.service';
import { SuggestionExceptionFilter } from './suggestion-exception.filter';

type SuggestionRequest = Request &
  BankBodyRequest & { correlationId?: string; actorContext?: ActorContext };

/** D11: the canonical 400/413 for a body that cannot be used; the submitted text is never echoed. */
async function readBody(req: SuggestionRequest): Promise<unknown> {
  try {
    return await readDecisionBody(req);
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

/** A session without its own shop is denied before the import id or the body is looked at. */
function shopActor(req: SuggestionRequest): SuggestionActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as SuggestionActor;
}

/** D10: written with res.end, so Express adds no ETag and never answers 304. */
function send(res: Response, data: unknown, correlation_id: string): void {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}

/** FEAT-BNK-02: listBankMatchSuggestions (A1) and decideBankMatchSuggestion (A2). */
@Controller('api/v1/bank-statements/imports')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SuggestionExceptionFilter)
export class BankMatchSuggestionsController {
  constructor(
    @Inject(BankMatchSuggestionsService) private readonly suggestions: BankMatchSuggestionsService,
    @Inject(SuggestionDecisionService) private readonly decisions: SuggestionDecisionService
  ) {}

  /**
   * 200 with suggestions to confirm; the route writes no feature row and links nothing. The shared
   * SessionGuard may still persist ACTIVE -> EXPIRED for an expired session before its 401 (D8).
   */
  @Get(':import_id/match-suggestions')
  @RequirePermissions(ALLOCATE_PERMISSION)
  async list(
    @Req() req: SuggestionRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, await this.suggestions.list(actor, importId), correlation_id);
  }

  /** D11–D17: confirm a suggestion as a SUGGESTED link or reject it; 200 for a replay too. */
  @Post(':import_id/match-suggestions/decisions')
  @ThrottleBucket('finance-write')
  @RequirePermissions(ALLOCATE_PERMISSION)
  async decide(
    @Req() req: SuggestionRequest,
    @Param('import_id') importId: string,
    @Res() res: Response
  ) {
    const actor: AllocationActor = shopActor(req);
    // D11: the body is read only after the guards and the shop check.
    const input = decisionInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, await this.decisions.decide(actor, importId, input, correlation_id), correlation_id);
  }
}
