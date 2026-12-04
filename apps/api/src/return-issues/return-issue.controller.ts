import {
  Body,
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
import type {
  ReturnIssueCaseDetailResponse,
  ReturnIssueCaseListResponse,
  ReturnIssueCaseReplayResponse,
  ReturnIssueCaseResponse,
  ReturnIssueLookupResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { ReturnIssueReadService } from './return-issue-read.service';
import { ReturnIssueExceptionFilter } from './return-issue.filter';
import { ReturnIssueService } from './return-issue.service';

type IssueRequest = Request &
  Parameters<RbacService['resolveActorFromSession']>[0] & {
    actorContext?: ActorContext;
    correlationId?: string;
  };

type IssuePayload =
  | ReturnIssueCaseResponse
  | ReturnIssueCaseReplayResponse
  | ReturnIssueCaseListResponse
  | ReturnIssueCaseDetailResponse
  | ReturnIssueLookupResponse;

/** Written with res.end so Express adds no ETag (no 304) on a private, no-store answer. */
function send(res: Response, status: number, payload: IssuePayload): void {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(payload));
}

/**
 * FEAT-RET-06: openReturnIssueCase (A1), listReturnIssueCases and getReturnIssueCase (A2),
 * lookupReturnForIssue (B2).
 * Body reading and undecodable ids: return-issue-body-parser.ts.
 */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnIssueExceptionFilter)
export class ReturnIssueController {
  constructor(
    @Inject(ReturnIssueService) private readonly issues: ReturnIssueService,
    @Inject(ReturnIssueReadService) private readonly reads: ReturnIssueReadService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** The tenant comes only from the session; a session without a shop is denied first. */
  private async shopActor(req: IssueRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  @Post(':return_id/issue-cases')
  async open(
    @Param('return_id') returnId: string,
    @Req() req: IssueRequest,
    @Res() res: Response,
    @Body() body: unknown
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { created, data } = await this.issues.open(actor, returnId, body, correlation_id);
    // 201 always holds at least one evidence id; a 200 replay may hold none in scope (D4).
    send(res, created ? 201 : 200, { success: true, data, meta: { correlation_id } });
  }

  /** B2 (D18): the return of one waybill, so the issue step can load its cases. Reads only. */
  @Get('issue-lookup')
  async lookup(@Req() req: IssueRequest, @Res() res: Response): Promise<void> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.reads.lookup(actor, req.query);
    send(res, 200, { success: true, data, meta: { correlation_id } });
  }

  @Get(':return_id/issue-cases')
  async list(
    @Param('return_id') returnId: string,
    @Req() req: IssueRequest,
    @Res() res: Response
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.reads.list(actor, returnId);
    send(res, 200, { success: true, data, meta: { correlation_id } });
  }

  @Get(':return_id/issue-cases/:case_id')
  async show(
    @Param('return_id') returnId: string,
    @Param('case_id') caseId: string,
    @Req() req: IssueRequest,
    @Res() res: Response
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.reads.get(actor, returnId, caseId);
    send(res, 200, { success: true, data, meta: { correlation_id } });
  }
}
