import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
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
import { CanonicalApiException } from '../auth/auth.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { invalid, trackingInput } from './claim-tracking-input';
import { ClaimTrackingReadService } from './claim-tracking-read.service';
import { ClaimTrackingService, TRACKING_PERMISSION } from './claim-tracking.service';

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

type ClaimRequest = Request & { correlationId?: string; actorContext?: ActorContext };

/** FEAT-CLM-04: claim follow-up steps (A1) and their timeline (A2). The filter writes errors. */
@Controller('api/v1/claims')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class ClaimTrackingController {
  constructor(
    @Inject(ClaimTrackingService) private readonly tracking: ClaimTrackingService,
    @Inject(ClaimTrackingReadService) private readonly timeline: ClaimTrackingReadService
  ) {}

  /** D9: no query parameter and no body; the A1 route reader turns an empty body into `{}`. */
  @Get(':id/tracking-events')
  @RequirePermissions(TRACKING_PERMISSION)
  async read(
    @Req() req: ClaimRequest,
    @Res() res: Response,
    @Param('id') id: string,
    @Body() body: unknown
  ) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const fields: { field: string; code: string }[] = [];
    if (Object.keys(req.query ?? {}).length > 0)
      fields.push({ field: 'query', code: 'NOT_ALLOWED' });
    const empty = body === undefined || (isRecord(body) && Object.keys(body).length === 0);
    if (!empty) fields.push({ field: 'body', code: 'NOT_ALLOWED' });
    if (fields.length > 0) invalid(fields);
    const data = await this.timeline.read(actor, id);
    // Written with res.end so Express adds no ETag: a cached 304 could hide a newer step.
    res
      .status(200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify({ data, meta: { correlation_id } }));
  }

  @Post(':id/tracking-events')
  @HttpCode(200)
  @RequirePermissions(TRACKING_PERMISSION)
  async record(
    @Req() req: ClaimRequest,
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: unknown
  ) {
    // A session without a shop is refused before the id, key or body is looked at.
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const input = trackingInput(body, key);
    const { data, replayed } = await this.tracking.record(actor, id, input, correlation_id);
    return { data, meta: { correlation_id, replayed } };
  }
}
