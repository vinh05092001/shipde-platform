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
import { SessionGuard } from '../session/session.guard';
import { RecommendationWeightsExceptionFilter } from './recommendation-weights.filter';
import { RecommendationWeightsService } from './recommendation-weights.service';
import { EDIT_PERMISSION, VIEW_PERMISSION, forbidden, type WeightsActor } from './weights-access';
import { weightsInput } from './weights-input';

type WeightsRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** Written with res.end: no ETag, so a client can never receive a stale 304 (D7). */
function send(res: Response, status: number, body: unknown) {
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** FEAT-SEL-02 A1: getRecommendationWeights and saveRecommendationWeights. */
@Controller('api/v1/shipping-options/recommendation-weights')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(RecommendationWeightsExceptionFilter)
export class RecommendationWeightsController {
  constructor(
    @Inject(RecommendationWeightsService) private readonly weights: RecommendationWeightsService
  ) {}

  /** The tenant comes only from the session actor; platform sessions without a shop are denied. */
  private actor(req: WeightsRequest): WeightsActor {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) forbidden();
    return { ...actor, merchantId: actor.merchantId, userId: actor.userId };
  }

  private correlation(req: WeightsRequest) {
    return req.correlationId || normalizeCorrelationId();
  }

  @Get()
  @RequirePermissions(VIEW_PERMISSION)
  async get(@Req() req: WeightsRequest, @Res() res: Response) {
    const data = await this.weights.current(this.actor(req));
    send(res, 200, { data, meta: { correlation_id: this.correlation(req) } });
  }

  @Post()
  @RequirePermissions(EDIT_PERMISSION)
  async save(@Req() req: WeightsRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = this.correlation(req);
    const data = await this.weights.save(actor, weightsInput(body), correlation_id);
    send(res, 201, { data, meta: { correlation_id } });
  }
}
