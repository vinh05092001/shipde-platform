import { Controller, Inject, Param, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierWebhooksErrorFilter } from './carrier-webhooks-error.filter';
import { CarrierWebhooksService } from './carrier-webhooks.service';

/**
 * FEAT-TRK-01 Slice A1: public carrier webhook receiver. The documented public-route exception
 * (D1): no session or RBAC guard, because the carrier has neither; the per-account HMAC signature
 * is the authentication, and the tenant comes from the verified account.
 */
@Controller('api/v1/carrier-webhooks')
@UseFilters(CarrierWebhooksErrorFilter)
export class CarrierWebhooksController {
  constructor(@Inject(CarrierWebhooksService) private readonly webhooks: CarrierWebhooksService) {}

  @Post(':accountId')
  async receive(
    @Req() req: Request & { correlationId?: string },
    @Res() res: Response,
    @Param('accountId') accountId: string
  ) {
    // Only the route-scoped raw reader produces a Buffer; anything else never reached it.
    if (!Buffer.isBuffer(req.body)) {
      throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Nội dung webhook không hợp lệ');
    }
    const data = await this.webhooks.ingest(accountId, req.headers, req.body);
    // 202 for a new delivery, 200 for a redelivery: both tell the carrier to stop retrying.
    res
      .status(data.status === 'ACCEPTED' ? 202 : 200)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      // res.end, not res.json: Express would add a weak ETag and could answer 304.
      .end(
        JSON.stringify({
          data,
          meta: { correlation_id: normalizeCorrelationId(req.correlationId) },
        })
      );
  }
}
