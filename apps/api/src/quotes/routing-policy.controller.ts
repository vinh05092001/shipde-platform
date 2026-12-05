import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RecommendationWeightsExceptionFilter } from '../recommendation-weights/recommendation-weights.filter';
import type { WeightsActor } from '../recommendation-weights/weights-access';
import { SessionGuard } from '../session/session.guard';
import { routingPolicyInput } from './routing-policy-input';
import {
  POLICY_EDIT_PERMISSION,
  POLICY_VIEW_PERMISSION,
  RoutingPolicyService,
  policyForbidden,
} from './routing-policy.service';

type PolicyRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** Written with res.end: no ETag, so a client never receives a stale 304 (SEL-02 D7). */
function send(res: Response, status: number, body: unknown) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** FEAT-SEL-03 A2: getRoutingPolicy and saveRoutingPolicy (D7, D8). */
@Controller('api/v1/shipping-options/routing-policy')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RecommendationWeightsExceptionFilter)
export class RoutingPolicyController {
  constructor(@Inject(RoutingPolicyService) private readonly policies: RoutingPolicyService) {}

  /** The tenant comes only from the session actor; platform sessions without a shop are denied. */
  private actor(req: PolicyRequest): WeightsActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) policyForbidden();
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  private correlation(req: PolicyRequest) {
    return req.correlationId || normalizeCorrelationId();
  }

  @Get()
  @RequirePermissions(POLICY_VIEW_PERMISSION)
  async get(@Req() req: PolicyRequest, @Res() res: Response) {
    const data = await this.policies.current(this.actor(req));
    send(res, 200, { data, meta: { correlation_id: this.correlation(req) } });
  }

  @Post()
  @RequirePermissions(POLICY_EDIT_PERMISSION)
  async save(@Req() req: PolicyRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const data = await this.policies.save(actor, routingPolicyInput(body), correlation_id);
    send(res, 201, { data, meta: { correlation_id } });
  }
}
