import {
  Body,
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  Post,
  Query,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { effectiveInput, listInput, policyInput } from './claim-policy-input';
import { emptyReviewInput, rejectInput } from './claim-policy-review-input';
import { ClaimPoliciesExceptionFilter } from './claim-policies.filter';
import {
  AUTHOR_PERMISSION,
  ClaimPoliciesService,
  VIEW_PERMISSION,
  type PolicyActor,
} from './claim-policies.service';
import { APPROVE_PERMISSION, ClaimPolicyReviewService } from './claim-policy-review.service';

type PolicyRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-CLP-01 A1–A3: create, list, resolve the effective, get, submit, approve and reject versions. */
@Controller('api/v1/policies/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ClaimPoliciesExceptionFilter)
export class ClaimPoliciesController {
  constructor(
    @Inject(ClaimPoliciesService) private readonly policies: ClaimPoliciesService,
    @Inject(ClaimPolicyReviewService) private readonly review: ClaimPolicyReviewService
  ) {}

  /** The tenant comes only from the session actor; platform sessions without a shop are denied. */
  private actor(req: PolicyRequest): PolicyActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  private correlation(req: PolicyRequest) {
    return req.correlationId || normalizeCorrelationId();
  }

  @Post()
  @HttpCode(201)
  @RequirePermissions(AUTHOR_PERMISSION)
  async create(@Req() req: PolicyRequest, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const data = await this.policies.create(actor, policyInput(body), correlation_id);
    return { data, meta: { correlation_id } };
  }

  @Get()
  @RequirePermissions(VIEW_PERMISSION)
  async list(@Req() req: PolicyRequest, @Query() query: Record<string, unknown>) {
    const { merchantId } = this.actor(req);
    const q = listInput(query);
    const data = await this.policies.list(merchantId, q);
    return {
      data,
      meta: { correlation_id: this.correlation(req), page: q.page, page_size: q.page_size },
    };
  }

  /** D24: declared before `:id`, so `effective` is never read as a policy id. */
  @Get('effective')
  @RequirePermissions(VIEW_PERMISSION)
  async effective(@Req() req: PolicyRequest, @Query() query: Record<string, unknown>) {
    const { merchantId } = this.actor(req);
    const q = effectiveInput(query);
    const data = await this.policies.effective(merchantId, q);
    return { data, meta: { correlation_id: this.correlation(req), effective_on: q.on } };
  }

  @Get(':id')
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: PolicyRequest, @Param('id') id: string) {
    const data = await this.policies.get(this.actor(req).merchantId, id);
    return { data, meta: { correlation_id: this.correlation(req) } };
  }

  @Post(':id/submit')
  @HttpCode(200)
  @RequirePermissions(AUTHOR_PERMISSION)
  async submit(@Req() req: PolicyRequest, @Param('id') id: string, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    emptyReviewInput(body);
    const data = await this.review.submit(actor, id, correlation_id);
    return { data, meta: { correlation_id } };
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermissions(APPROVE_PERMISSION)
  async approve(@Req() req: PolicyRequest, @Param('id') id: string, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    emptyReviewInput(body);
    const data = await this.review.approve(actor, id, correlation_id);
    return { data, meta: { correlation_id } };
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermissions(APPROVE_PERMISSION)
  async reject(@Req() req: PolicyRequest, @Param('id') id: string, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const { reason } = rejectInput(body);
    const data = await this.review.reject(actor, id, reason, correlation_id);
    return { data, meta: { correlation_id } };
  }
}
