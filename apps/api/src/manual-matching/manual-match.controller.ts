import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  Controller,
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
import { CarrierStatementsExceptionFilter } from '../carrier-statements/carrier-statements.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { answerBodyError } from './manual-match-http';
import { linkInput, pathId, unlinkInput } from './manual-match-input';
import { MATCH_PERMISSION } from './manual-match-rules';
import { ManualMatchService, type MatchActor } from './manual-match.service';

type MatchRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/**
 * A session without its own shop is denied before the path or body is looked at (D2); a body the
 * reader refused (D8) is answered only after that and the path id.
 */
export function shopActor(req: MatchRequest): MatchActor {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  }
  return actor as MatchActor;
}

export function send(res: Response, status: number, data: unknown, correlation_id: string) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify({ data, meta: { correlation_id } }));
}

/** FEAT-MAT-03 A1: linkStatementLine and unlinkStatementLineMatch. */
@Controller('api/v1')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class ManualMatchController {
  constructor(@Inject(ManualMatchService) private readonly matches: ManualMatchService) {}

  /** 201 for a new link, 200 when the line is already linked to the same shipment (replay). */
  @Post('carrier-statement-lines/:lineId/matches')
  @ThrottleBucket('finance-write')
  @RequirePermissions(MATCH_PERMISSION)
  async link(
    @Req() req: MatchRequest,
    @Param('lineId') lineId: string,
    @Body() body: unknown,
    @Res() res: Response
  ) {
    const actor = shopActor(req);
    const id = pathId(lineId);
    if (answerBodyError(req, res)) return;
    const input = linkInput(body);
    const correlationId = req.correlationId || normalizeCorrelationId();
    const result = await this.matches.link(actor, id, input, correlationId);
    send(res, result.created ? 201 : 200, result.data, correlationId);
  }

  /** 200 with the unlinked match; an already unlinked match replays its stored unlink. */
  @Post('carrier-statement-line-matches/:matchId/unlink')
  @ThrottleBucket('finance-write')
  @RequirePermissions(MATCH_PERMISSION)
  async unlink(
    @Req() req: MatchRequest,
    @Param('matchId') matchId: string,
    @Body() body: unknown,
    @Res() res: Response
  ) {
    const actor = shopActor(req);
    const id = pathId(matchId);
    if (answerBodyError(req, res)) return;
    const input = unlinkInput(body);
    const correlationId = req.correlationId || normalizeCorrelationId();
    const result = await this.matches.unlink(actor, id, input, correlationId);
    send(res, 200, result.data, correlationId);
  }
}
