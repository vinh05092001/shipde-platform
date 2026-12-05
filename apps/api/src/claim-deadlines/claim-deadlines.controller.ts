import {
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
import type { ClaimDeadlineRecordResponse, ClaimDeadlineResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { deadlineQuery } from './claim-deadline-input';
import { raiseRecordBodyError } from './claim-deadline-record-http';
import { ClaimDeadlineRecordService } from './claim-deadline-record.service';
import { ClaimDeadlinesService, DEADLINE_PERMISSION } from './claim-deadlines.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
  claimDeadlineBodyRefused?: boolean;
};

/** Written with res.end so Express adds no ETag: a cached 304 could hide a changed deadline. */
function sendNoStore(res: Response, body: unknown) {
  res
    .status(200)
    .setHeader('Cache-Control', 'private, no-store')
    .setHeader('Content-Type', 'application/json; charset=utf-8')
    .end(JSON.stringify(body));
}

/** A session without a shop is refused before the query, id or body is read. */
function shopActor(req: ShopRequest): ActorContext {
  const actor = req.actorContext;
  if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
  return actor;
}

/**
 * FEAT-CLM-01 A1 getClaimDeadline and A2 recordClaimDeadline. The canonical /orders envelope
 * filter is reused (D7).
 */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimDeadlinesController {
  constructor(
    @Inject(ClaimDeadlinesService) private readonly deadlines: ClaimDeadlinesService,
    @Inject(ClaimDeadlineRecordService) private readonly records: ClaimDeadlineRecordService
  ) {}

  /** The guard checks the grant; a session without a shop is refused before the query is read. */
  @Get('deadline')
  @RequirePermissions(DEADLINE_PERMISSION)
  async read(@Req() req: ShopRequest, @Res() res: Response, @Query() query: unknown) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const q = deadlineQuery((query ?? {}) as Record<string, unknown>, new Date());
    const body: ClaimDeadlineResponse = {
      data: await this.deadlines.calculate(actor, q),
      meta: { correlation_id },
    };
    sendNoStore(res, body);
  }

  /** D9/D14: no body; a refused one is raised only after 401/403 and the shop check. */
  @Post(':id/deadline')
  @RequirePermissions(DEADLINE_PERMISSION)
  async record(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = shopActor(req);
    const correlation_id = req.correlationId || normalizeCorrelationId();
    raiseRecordBodyError(req);
    const { data, changed } = await this.records.record(actor, id, correlation_id);
    const body: ClaimDeadlineRecordResponse = { data, meta: { correlation_id, changed } };
    sendNoStore(res, body);
  }
}
