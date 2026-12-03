import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type {
  SettlementThresholdListResponse,
  SettlementThresholdResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { type BodyRequest, throwBodyProblem } from './settlement-threshold-body-parser';
import { listInput, thresholdInput } from './settlement-threshold-input';
import { SettlementThresholdsExceptionFilter } from './settlement-thresholds.filter';
import {
  AUTHOR_PERMISSION,
  SettlementThresholdsService,
  VIEW_PERMISSION,
} from './settlement-thresholds.service';

type ThresholdRequest = Request &
  BodyRequest & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-SET-02 A1: createSettlementThreshold and listSettlementThresholds. */
@Controller('api/v1/policies/settlement-thresholds')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SettlementThresholdsExceptionFilter)
export class SettlementThresholdsController {
  constructor(
    @Inject(SettlementThresholdsService) private readonly thresholds: SettlementThresholdsService
  ) {}

  /**
   * The tenant comes only from the session; a session without a shop is 403 before any input is
   * judged, including a body problem the route-scoped reader recorded (400/413/415), which is
   * thrown only after this check. The guard's permission check is a first filter: the service
   * re-reads session, permission, tenant and grants in one snapshot (D5).
   */
  private actor(req: ThresholdRequest): ActorContext {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    throwBodyProblem(req);
    return actor;
  }

  /** Written with `res.end`, so Express adds no ETag and a 304 is never sent. */
  private send(res: Response, status: number, body: object) {
    res.status(status);
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(body));
  }

  @Post()
  @RequirePermissions(AUTHOR_PERMISSION)
  async create(@Req() req: ThresholdRequest, @Res() res: Response, @Body() body: unknown) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.thresholds.create(actor, thresholdInput(body), correlation_id);
    const out: SettlementThresholdResponse = { data, meta: { correlation_id } };
    this.send(res, 201, out);
  }

  @Get()
  @RequirePermissions(VIEW_PERMISSION)
  async list(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ) {
    const actor = this.actor(req);
    const q = listInput(query);
    const data = await this.thresholds.list(actor, q);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const out: SettlementThresholdListResponse = {
      data,
      meta: { correlation_id, page: q.page, page_size: q.page_size },
    };
    this.send(res, 200, out);
  }
}
