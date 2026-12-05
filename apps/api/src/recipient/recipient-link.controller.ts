import {
  Controller,
  Get,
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
import type { RecipientTrackingLinkResponse, RecipientTrackingResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { TRACK_PERMISSION } from '../tracking/tracking.service';
import { extractClientIp } from '../utils/ip.util';
import { RecipientLinkService } from './recipient-link.service';

type ShopRequest = Request & {
  merchantId?: string;
  correlationId?: string;
  actorContext?: ActorContext;
};

/** Written with res.end so Express adds no ETag; nothing here may be cached (D7). */
function send(res: Response, status: number, body: unknown, publicView = false) {
  res.status(status).setHeader('Cache-Control', 'private, no-store');
  if (publicView)
    res.setHeader('Referrer-Policy', 'no-referrer').setHeader('X-Robots-Tag', 'noindex');
  res.setHeader('Content-Type', 'application/json; charset=utf-8').end(JSON.stringify(body));
}

/** FEAT-RECIP-01 A1, staff side: createRecipientTrackingLink. */
@Controller('api/v1/shipments')
@UseGuards(RbacSeedGuard, SessionGuard, PermissionsGuard)
@UseFilters(OrderErrorFilter)
export class RecipientLinkController {
  constructor(@Inject(RecipientLinkService) private readonly links: RecipientLinkService) {}

  /** The guard checks the permission; the service re-checks session, locked grants and scope (D4). */
  @Post(':id/recipient-links')
  @RequirePermissions(TRACK_PERMISSION)
  async create(@Req() req: ShopRequest, @Res() res: Response, @Param('id') id: string) {
    const actor = req.actorContext;
    if (!actor?.merchantId || !actor.userId || actor.merchantId !== req.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const data = await this.links.issue(actor, id, correlation_id);
    const body: RecipientTrackingLinkResponse = { data, meta: { correlation_id } };
    send(res, 201, body);
  }
}

/** FEAT-RECIP-01 A1, recipient side: getRecipientTracking. No session: the token is the grant. */
@Controller('api/v1/recipient-tracking')
@UseFilters(OrderErrorFilter)
export class RecipientTrackingController {
  constructor(
    @Inject(RecipientLinkService) private readonly links: RecipientLinkService,
    @Inject(RateLimitService) private readonly limits: RateLimitService
  ) {}

  /** The per-IP limit is consumed before the token lookup, so no request reaches the database unpaid. */
  @Get(':token')
  async read(@Req() req: ShopRequest, @Res() res: Response, @Param('token') token: string) {
    const limit = await this.limits.checkRecipientTrackingLimit(extractClientIp(req));
    if (!limit.allowed)
      throw new CanonicalApiException(
        429,
        'RATE_LIMITED',
        limit.reason ?? 'Quá nhiều lượt xem liên kết theo dõi. Vui lòng thử lại sau.',
        true,
        undefined,
        undefined,
        limit.retryAfterSeconds
      );
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const { view, evaluated_at } = await this.links.read(token);
    const body: RecipientTrackingResponse = { data: view, meta: { correlation_id, evaluated_at } };
    send(res, 200, body, true);
  }
}
