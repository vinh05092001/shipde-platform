import { ThrottleBucket } from '../throttle/throttle.policy';
import {
  Body,
  type CanActivate,
  Controller,
  type ExecutionContext,
  Get,
  Inject,
  Injectable,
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
import type {
  SettlementOpeningCarryDetailResponse,
  SettlementOpeningCarryDiscoveryResponse,
  SettlementOpeningCarryResponse,
  SettlementThresholdEffectiveResponse,
  SettlementThresholdListResponse,
  SettlementThresholdResponse,
} from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import {
  OPENING_CARRY_READ_PERMISSIONS,
  SettlementOpeningCarryService,
} from './settlement-opening-carry.service';
import { type BodyRequest, throwBodyProblem } from './settlement-threshold-body-parser';
import {
  APPROVE_PERMISSION,
  SettlementThresholdApprovalService,
} from './settlement-threshold-approval.service';
import { effectiveInput, invalid, listInput, thresholdInput } from './settlement-threshold-input';
import { forbidden } from './settlement-threshold-scope';
import { SettlementThresholdsExceptionFilter } from './settlement-thresholds.filter';
import {
  AUTHOR_PERMISSION,
  SettlementThresholdsService,
  VIEW_PERMISSION,
} from './settlement-thresholds.service';

type ThresholdRequest = Request &
  BodyRequest & { correlationId?: string; actorContext?: ActorContext };

@Injectable()
export class OpeningCarryDiscoveryGuard implements CanActivate {
  constructor(@Inject(RbacService) private readonly rbac: RbacService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const actor = await this.rbac.resolveActorFromSession(req);
    const permissions = await this.rbac.getActorPermissions(actor);
    if (!OPENING_CARRY_READ_PERMISSIONS.some((grant) => permissions.includes(grant))) forbidden();
    req.actorContext = actor;
    return true;
  }
}

/** FEAT-SET-02: remittance thresholds and opening carry. */
@Controller('api/v1/policies/settlement-thresholds')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(SettlementThresholdsExceptionFilter)
export class SettlementThresholdsController {
  constructor(
    @Inject(SettlementThresholdsService) private readonly thresholds: SettlementThresholdsService,
    @Inject(SettlementThresholdApprovalService)
    private readonly approval: SettlementThresholdApprovalService,
    @Inject(SettlementOpeningCarryService)
    private readonly openingCarry: SettlementOpeningCarryService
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
  @ThrottleBucket('finance-write')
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

  /** D11, D13: the version in effect for one account on one date, or null. */
  @Get('effective')
  @RequirePermissions(VIEW_PERMISSION)
  async effective(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ) {
    const actor = this.actor(req);
    const data = await this.approval.effective(actor, effectiveInput(query));
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const out: SettlementThresholdEffectiveResponse = { data, meta: { correlation_id } };
    this.send(res, 200, out);
  }

  /** D10, D13: no body or `{}`; the approver must differ from the author. */
  @Post(':id/approve')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async approve(@Req() req: ThresholdRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = this.actor(req);
    const body = req.body;
    if (
      body !== undefined &&
      (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length > 0)
    )
      invalid('body', 'UNEXPECTED_BODY');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.approval.approve(actor, id, correlation_id);
    const out: SettlementThresholdResponse = { data, meta: { correlation_id } };
    this.send(res, 200, out);
  }

  @Post('opening-carry')
  @ThrottleBucket('finance-write')
  @RequirePermissions(AUTHOR_PERMISSION)
  async draftOpeningCarry(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Body() body: unknown
  ) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.openingCarry.draft(actor, body, correlation_id);
    const out: SettlementOpeningCarryResponse = { data, meta: { correlation_id } };
    this.send(res, 201, out);
  }

  @Get('opening-carry')
  @UseGuards(OpeningCarryDiscoveryGuard)
  async currentOpeningCarry(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Query() query: Record<string, unknown>
  ) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.openingCarry.current(actor, query);
    const out: SettlementOpeningCarryDiscoveryResponse = { data, meta: { correlation_id } };
    this.send(res, 200, out);
  }

  @Post('opening-carry/:id/approve')
  @ThrottleBucket('finance-write')
  @RequirePermissions(APPROVE_PERMISSION)
  async approveOpeningCarry(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Param('id') id: string
  ) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.openingCarry.approve(actor, id, req.body, correlation_id);
    const out: SettlementOpeningCarryResponse = { data, meta: { correlation_id } };
    this.send(res, 200, out);
  }

  @Get('opening-carry/:id')
  @RequirePermissions(APPROVE_PERMISSION)
  async openingCarryDetail(
    @Req() req: ThresholdRequest,
    @Res() res: Response,
    @Param('id') id: string
  ) {
    const actor = this.actor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.openingCarry.detail(actor, id);
    const out: SettlementOpeningCarryDetailResponse = { data, meta: { correlation_id } };
    this.send(res, 200, out);
  }
}
