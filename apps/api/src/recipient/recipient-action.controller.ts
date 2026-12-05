import { Controller, Inject, Param, Post, Req, Res, UseFilters } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CORRELATION_ID_HEADER, normalizeCorrelationId } from '@shipde/config';
import type { RecipientActionResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { RateLimitService } from '../auth/rate-limit.service';
import { OrderErrorFilter } from '../orders/order-error.filter';
import { extractClientIp } from '../utils/ip.util';
import { bodyProblemError, type RecipientBodyProblem } from './recipient-action-parser';
import { RecipientActionService } from './recipient-action.service';

/** FEAT-RECIP-02 A1: createRecipientAction. No session: the link token is the grant (D7). */
@Controller('api/v1/recipient-tracking')
@UseFilters(OrderErrorFilter)
export class RecipientActionController {
  constructor(
    @Inject(RecipientActionService) private readonly actions: RecipientActionService,
    @Inject(RateLimitService) private readonly limits: RateLimitService
  ) {}

  /**
   * The per-IP limit is consumed first, so no submission reaches the database unpaid and a malformed
   * body pays too (D5). The correlation id is always a fresh server UUID: a client value could carry
   * the link token or the Idempotency-Key into the response or the audit row (D8).
   */
  @Post(':token/actions')
  async create(
    @Req() req: Request & { correlationId?: string; recipientBodyProblem?: RecipientBodyProblem },
    @Res() res: Response,
    @Param('token') token: string
  ) {
    const correlation_id = normalizeCorrelationId();
    // The error filter answers with req.correlationId; the middleware set the header to the client's.
    req.correlationId = correlation_id;
    res.setHeader(CORRELATION_ID_HEADER, correlation_id);
    const limit = await this.limits.checkRecipientActionLimit(extractClientIp(req));
    if (!limit.allowed)
      throw new CanonicalApiException(
        429,
        'RATE_LIMITED',
        limit.reason ?? 'Quá nhiều yêu cầu từ liên kết theo dõi. Vui lòng thử lại sau.',
        true,
        undefined,
        undefined,
        limit.retryAfterSeconds
      );
    if (req.recipientBodyProblem) throw bodyProblemError(req.recipientBodyProblem);
    const { replayed, data } = await this.actions.submit(
      token,
      req.headers['idempotency-key'],
      req.body,
      correlation_id
    );
    const body: RecipientActionResponse = { data, meta: { correlation_id } };
    // Written with res.end: no ETag, nothing cached, no referrer, not indexed (as getRecipientTracking).
    res
      .status(replayed ? 200 : 201)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('Referrer-Policy', 'no-referrer')
      .setHeader('X-Robots-Tag', 'noindex')
      .setHeader('Content-Type', 'application/json; charset=utf-8')
      .end(JSON.stringify(body));
  }
}
