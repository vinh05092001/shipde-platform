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
import { CarrierStatementsExceptionFilter } from '../carrier-statements/carrier-statements.filter';
import type { StatementActor } from '../carrier-statements/carrier-statements.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { answerLinesBody } from './statement-match-guard';
import { linesImportId } from './statement-match-lines';
import { StatementMatchLinesService } from './statement-match-lines.service';
import { StatementMatchService } from './statement-match.service';
import { MATCH_PERMISSION } from './waybill-match.service';

type MatchRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-MAT-01 A2: matchCarrierStatementWaybills; C1: listCarrierStatementWaybillMatches. */
@Controller('api/v1/carrier-statements')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(CarrierStatementsExceptionFilter)
export class StatementMatchController {
  constructor(
    @Inject(StatementMatchService) private readonly matches: StatementMatchService,
    @Inject(StatementMatchLinesService) private readonly lines: StatementMatchLinesService
  ) {}

  /** D20/D21: shop check, path id, then a refused body, then the snapshot read of one page. */
  @Get('imports/:id/waybill-matches')
  @RequirePermissions(MATCH_PERMISSION)
  async list(@Req() req: MatchRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const importId = linesImportId(id);
    if (answerLinesBody(req, res)) return;
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.lines.list(actor as StatementActor, importId, req.originalUrl);
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }

  /** D10: 201 when this request matched the lines, 200 with the stored results when already run. */
  @Post('imports/:id/waybill-matches')
  @ThrottleBucket('finance-write')
  @RequirePermissions(MATCH_PERMISSION)
  async match(@Req() req: MatchRequest, @Param('id') id: string, @Res() res: Response) {
    const actor = req.actorContext;
    // A session without its own shop is denied before the path id is looked at.
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const result = await this.matches.run(actor as StatementActor, id, correlation_id);
    res
      .status(result.created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data: result.data, meta: { correlation_id } }));
  }
}
