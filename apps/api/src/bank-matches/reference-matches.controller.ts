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
import { UUID } from '../bank-statements/bank-statement-input';
import { BankBodyError, type BankBodyRequest } from '../bank-statements/bank-statement-body-parser';
import { BankStatementsExceptionFilter } from '../bank-statements/bank-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { ALLOCATE_PERMISSION } from './bank-matches.service';
import { matchListQuery, matchNotFound } from './match-list-input';
import { MatchListService } from './match-list.service';
import { readUnlinkBody } from './unlink-body-parser';
import { unlinkInput } from './unlink-input';
import { UNLINK_PERMISSIONS, UnlinkService } from './unlink.service';

type MatchRequest = Request &
  BankBodyRequest & { correlationId?: string; actorContext?: ActorContext };

/** D16: the canonical 400/413 for a body that cannot be used; the submitted text is never echoed. */
async function readBody(req: MatchRequest): Promise<unknown> {
  try {
    return await readUnlinkBody(req);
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

/** A1 D10: written with res.end so no ETag is added and no 304 can be answered. */
function send(res: Response, data: unknown, correlation_id: string): void {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}

/** D7: a session without its own shop is denied before the query, the path id or the body. */
function shopActor(req: MatchRequest): AllocationActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as AllocationActor;
}

/** FEAT-BNK-01 A2: listBankReferenceMatches and unlinkBankReferenceMatch. */
@Controller('api/v1/bank-reference-matches')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(BankStatementsExceptionFilter)
export class ReferenceMatchesController {
  constructor(
    @Inject(MatchListService) private readonly lists: MatchListService,
    @Inject(UnlinkService) private readonly unlinks: UnlinkService
  ) {}

  /** D12: one bank import's or one batch's links inside the caller's account scope. */
  @Get()
  @RequirePermissions(ALLOCATE_PERMISSION)
  async list(@Req() req: MatchRequest, @Res() res: Response) {
    const actor = shopActor(req);
    const query = matchListQuery((req.query ?? {}) as Record<string, unknown>);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    send(res, await this.lists.list(actor, query), correlation_id);
  }

  /** D13–D16: a Finance approver unlinks; 200 for a new unlink and for a same-reason replay. */
  @Post(':id/unlink')
  @ThrottleBucket('finance-write')
  @RequirePermissions(...UNLINK_PERMISSIONS)
  async unlink(@Req() req: MatchRequest, @Res() res: Response, @Param('id') id: unknown) {
    const actor = shopActor(req);
    // A malformed id (a rewritten `%FF` included) is the identical 404, before the body is read.
    if (typeof id !== 'string' || !UUID.test(id)) matchNotFound('match_id');
    const input = unlinkInput(await readBody(req));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.unlinks.unlink(actor, id, input, correlation_id);
    send(res, result.data, correlation_id);
  }
}
