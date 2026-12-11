import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { listInput, policyInput } from './settlement-policy-input';
import { emptyReviewInput, rejectInput } from './settlement-policy-review-input';
import {
  APPROVE_PERMISSION,
  SettlementPolicyReviewService,
} from './settlement-policy-review.service';
import { SettlementPoliciesExceptionFilter } from './settlement-policies.filter';
import {
  AUTHOR_PERMISSION,
  SettlementPoliciesService,
  VIEW_PERMISSION,
} from './settlement-policies.service';

type PolicyRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-SET-01 A1/A2: create, list and get versions; submit, approve and reject them. */
@Controller('api/v1/policies/settlement')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SettlementPoliciesExceptionFilter)
export class SettlementPoliciesController {
  constructor(
    @Inject(SettlementPoliciesService) private readonly policies: SettlementPoliciesService,
    @Inject(SettlementPolicyReviewService) private readonly review: SettlementPolicyReviewService
  ) {}

  /**
   * The tenant comes only from the session actor; platform sessions without a shop are denied. The
   * guard's permission read is only a first filter: the service re-reads permission, tenant and
   * grants in one locked snapshot (D5).
   */
  private actor(req: PolicyRequest): ActorContext {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return actor;
  }

  private correlation(req: PolicyRequest) {
    return req.correlationId || normalizeCorrelationId();
  }

  /** Written with `res.end`, so Express adds no ETag and a 304 is never sent. */
  private send(res: Response, status: number, body: object) {
    res.status(status);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  }

  @Post()
  @ThrottleBucket('finance-write')
  @RequirePermissions(AUTHOR_PERMISSION)
  async create(@Req() req: PolicyRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const data = await this.policies.create(actor, policyInput(body), correlation_id);
    this.send(res, 201, { data, meta: { correlation_id } });
  }

  @Get()
  @RequirePermissions(VIEW_PERMISSION)
  async list(
    @Req() req: PolicyRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ) {
    const actor = this.actor(req);
    const q = listInput(query);
    const data = await this.policies.list(actor, q);
    const meta = { correlation_id: this.correlation(req), page: q.page, page_size: q.page_size };
    this.send(res, 200, { data, meta });
  }

  @Get(':id')
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: PolicyRequest, @Res() res: Response, @Param('id') id: string) {
    const data = await this.policies.get(this.actor(req), id);
    this.send(res, 200, { data, meta: { correlation_id: this.correlation(req) } });
  }

  @Post(':id/submit')
  @ThrottleBucket('finance-write')
  @RequirePermissions(AUTHOR_PERMISSION)
  async submit(@Req() req: PolicyRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    emptyReviewInput(req.body);
    const data = await this.review.submit(actor, id, correlation_id);
    this.send(res, 200, { data, meta: { correlation_id } });
  }

  @Post(':id/approve')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async approve(@Req() req: PolicyRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    emptyReviewInput(req.body);
    const data = await this.review.approve(actor, id, correlation_id);
    this.send(res, 200, { data, meta: { correlation_id } });
  }

  @Post(':id/reject')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async reject(@Req() req: PolicyRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const { reason } = rejectInput(req.body);
    const data = await this.review.reject(actor, id, reason, correlation_id);
    this.send(res, 200, { data, meta: { correlation_id } });
  }
}
