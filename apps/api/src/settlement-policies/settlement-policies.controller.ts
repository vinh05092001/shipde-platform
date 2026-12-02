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
import { listInput, policyInput } from './settlement-policy-input';
import { SettlementPoliciesExceptionFilter } from './settlement-policies.filter';
import { SettlementPoliciesService, type PolicyActor } from './settlement-policies.service';

type PolicyRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** D5: viewing uses the contract-rate grant; authoring a draft uses the rate/policy author grant. */
export const VIEW_PERMISSION = 'reconciliation:view_contract_rates';
export const AUTHOR_PERMISSION = 'reconciliation:author_rate_policy';

/** FEAT-SET-01 A1: createSettlementPolicy, listSettlementPolicies and getSettlementPolicy. */
@Controller('api/v1/policies/settlement')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SettlementPoliciesExceptionFilter)
export class SettlementPoliciesController {
  constructor(
    @Inject(SettlementPoliciesService) private readonly policies: SettlementPoliciesService
  ) {}

  /** The tenant comes only from the session actor; platform sessions without a shop are denied. */
  private actor(req: PolicyRequest): PolicyActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    return { merchantId: actor.merchantId, userId: actor.userId };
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

  @Get(':id')
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: PolicyRequest, @Param('id') id: string) {
    const data = await this.policies.get(this.actor(req).merchantId, id);
    return { data, meta: { correlation_id: this.correlation(req) } };
  }
}
