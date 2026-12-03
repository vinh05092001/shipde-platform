import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Param,
  Post,
  Query,
  Req,
  Res,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { ReturnCustodyHandoverResponse, ReturnCustodyResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import { SessionGuard } from '../session/session.guard';
import { CUSTODY_HOLD } from './custody-access';
import type { BodyProblem } from './custody-input';
import { ReturnCustodyFilter } from './custody.filter';
import { ReturnCustodyService } from './custody.service';

type CustodyRequest = Parameters<RbacService['resolveActorFromSession']>[0] & {
  correlationId?: string;
  actorContext?: ActorContext;
  /** Recorded by the route-scoped body reader; raised by the service after authorization (D6). */
  custodyBodyProblem?: BodyProblem;
};

function send(res: Response, status: number, body: unknown) {
  // Not cacheable; end() bypasses Express send(), so no ETag and never a 304.
  res
    .status(status)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** FEAT-RET-05 A1: getReturnCustody and recordReturnHandover. */
@Controller('api/v1/returns')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(ReturnCustodyFilter)
export class ReturnCustodyController {
  constructor(
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ReturnCustodyService) private readonly custody: ReturnCustodyService
  ) {}

  /** The tenant comes only from the session; platform sessions without a shop are denied first. */
  private async shopActor(req: CustodyRequest): Promise<ActorContext> {
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!req.merchantId || !actor.merchantId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    return actor;
  }

  // Either read permission suffices (D2), so the service checks it inside its transaction.
  @Get(':return_id/custody')
  async history(
    @Req() req: CustodyRequest,
    @Res() res: Response,
    @Param('return_id') id: string,
    @Query() raw: Record<string, unknown>
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const { data, query } = await this.custody.history(actor, id, raw, req.custodyBodyProblem);
    const body: ReturnCustodyResponse = {
      data,
      meta: {
        correlation_id: normalizeCorrelationId(req.correlationId),
        page: query.page,
        page_size: query.page_size,
        as_of_seq: query.as_of_seq,
      },
    };
    send(res, 200, body);
  }

  @Post(':return_id/custody/handovers')
  @RequirePermissions(CUSTODY_HOLD)
  async handover(
    @Req() req: CustodyRequest,
    @Res() res: Response,
    @Param('return_id') id: string,
    @Body() payload: unknown,
    @Headers('idempotency-key') key: unknown
  ): Promise<void> {
    const actor = await this.shopActor(req);
    const { event, replayed } = await this.custody.handover(
      actor,
      id,
      payload,
      key,
      req.custodyBodyProblem
    );
    const body: ReturnCustodyHandoverResponse = {
      data: event,
      meta: { correlation_id: normalizeCorrelationId(req.correlationId), replayed },
    };
    send(res, replayed ? 200 : 201, body);
  }
}
