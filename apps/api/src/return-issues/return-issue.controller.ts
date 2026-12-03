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
import type { ReturnIssueCaseReplayResponse, ReturnIssueCaseResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { ReturnIssueExceptionFilter } from './return-issue.filter';
import { ReturnIssueService } from './return-issue.service';

type IssueRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    actorContext?: ActorContext;
    correlationId?: string;
  };

/** FEAT-RET-06 A1: openReturnIssueCase. Body reading: return-issue-body-parser.ts. */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnIssueExceptionFilter)
export class ReturnIssueController {
  constructor(
    @Inject(ReturnIssueService) private readonly issues: ReturnIssueService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Post(':return_id/issue-cases')
  async open(
    @Param('return_id') returnId: string,
    @Req() req: IssueRequest,
    @Res() res: Response,
    @Body() body: unknown
  ): Promise<void> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    // The tenant comes only from the session; a session without a shop is denied first.
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { created, data } = await this.issues.open(actor, returnId, body, correlation_id);
    // 201 always holds at least one evidence id; a 200 replay may hold none in scope (D4).
    const payload: ReturnIssueCaseResponse | ReturnIssueCaseReplayResponse = {
      success: true,
      data,
      meta: { correlation_id },
    };
    // Written with res.end so Express adds no ETag (no 304) on a private, no-store answer.
    res
      .status(created ? 201 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(payload));
  }
}
