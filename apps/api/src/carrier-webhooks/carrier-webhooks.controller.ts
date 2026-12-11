import { Controller, Inject, Param, Post, Req, Res, UseFilters } from '@nestjs/common';
import { ViettelStatus } from '../viettel-post/viettel-status';
import { signatureRejected } from './webhook-signature';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { extractClientIp } from '../utils/ip.util';
import { SkipThrottle } from '../throttle/throttle.policy';
import { CarrierWebhooksErrorFilter } from './carrier-webhooks-error.filter';
import { CarrierWebhooksService } from './carrier-webhooks.service';
import { takeGhtkHash, webhookMediaType } from './webhook-body-reader';

/**
 * FEAT-TRK-01 Slices A1/A2a: public carrier webhook receiver. The documented public-route exception
 * (D1): no session or RBAC guard, because the carrier has neither; the per-account HMAC signature
 * is the authentication, and the tenant comes from the verified account. A per-client-IP rate limit
 * (D8) runs before signature verification or any database lookup.
 */
// Exempt from the global throttle: carrier traffic is not user traffic and has its own D8 limit.
@Controller('api/v1/carrier-webhooks')
@SkipThrottle()
@UseFilters(CarrierWebhooksErrorFilter)
export class CarrierWebhooksController {
  constructor(
    @Inject(CarrierWebhooksService) private readonly webhooks: CarrierWebhooksService,
    @Inject(RateLimitService) private readonly limits: RateLimitService,
    @Inject(ViettelStatus) private readonly viettel: ViettelStatus | null
  ) {}

  private async checkedBody(req: Request): Promise<Buffer> {
    // D8: per-client-IP quota across all account IDs runs before signature verification or DB work.
    const limit = await this.limits.checkCarrierWebhookLimit(extractClientIp(req));
    if (!limit.allowed) {
      throw new CanonicalApiException(
        429,
        'RATE_LIMITED',
        limit.reason ?? 'Quá nhiều yêu cầu webhook từ địa chỉ IP này. Vui lòng thử lại sau.',
        true,
        undefined,
        undefined,
        limit.retryAfterSeconds ?? 1
      );
    }
    // Only the route-scoped raw reader produces a Buffer; anything else never reached it.
    if (!Buffer.isBuffer(req.body)) {
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Nội dung webhook không hợp lệ');
    }
    return req.body;
  }

  @Post('viettel-post/:accountId')
  async receiveViettel(
    @Req() req: Request & { correlationId?: string },
    @Res() res: Response,
    @Param('accountId') accountId: string
  ) {
    const raw = await this.checkedBody(req);
    if (!this.viettel) throw signatureRejected();
    const data = await this.viettel.receive(accountId, req.query.key_version ?? '1', raw);
    this.respond(res, 200, data, req.correlationId);
  }

  @Post('ghn/:accountId')
  async receiveGhn(
    @Req() req: Request & { correlationId?: string },
    @Res() res: Response,
    @Param('accountId') accountId: string
  ) {
    const raw = await this.checkedBody(req);
    const values = req.headersDistinct.authorization;
    const data = await this.webhooks.ingestGhn(
      accountId,
      values?.length === 1 ? values[0] : undefined,
      raw
    );
    this.respond(res, data.status === 'ACCEPTED' ? 202 : 200, data, req.correlationId);
  }

  @Post('ghtk/:accountId')
  async receiveGhtk(
    @Req() req: Request & { correlationId?: string },
    @Res() res: Response,
    @Param('accountId') accountId: string
  ) {
    const raw = await this.checkedBody(req);
    const media = webhookMediaType(req.headers['content-type']);
    if (!media)
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Nội dung webhook không hợp lệ');
    const data = await this.webhooks.ingestGhtk(accountId, takeGhtkHash(req), raw, media);
    // GHTK acknowledges only 200, even for the first successful delivery.
    this.respond(res, 200, data, req.correlationId);
  }

  @Post(':accountId')
  async receive(
    @Req() req: Request & { correlationId?: string },
    @Res() res: Response,
    @Param('accountId') accountId: string
  ) {
    const data = await this.webhooks.ingest(accountId, req.headers, await this.checkedBody(req));
    this.respond(res, data.status === 'ACCEPTED' ? 202 : 200, data, req.correlationId);
  }

  private respond(res: Response, status: number, data: unknown, correlationId?: string) {
    res
      .status(status)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      // res.end, not res.json: Express would add a weak ETag and could answer 304.
      .end(
        JSON.stringify({
          data,
          meta: { correlation_id: normalizeCorrelationId(correlationId) },
        })
      );
  }
}
