import {
  Body,
  Controller,
  HttpCode,
  Inject,
  Post,
  Req,
  UseFilters,
  UseGuards,
} from '@nestjs/common';
import type { Request } from 'express';
import { normalizeCorrelationId } from '@shipde/config';
import type { components } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PermissionsGuard, RbacSeedGuard, RequirePermissions } from '../rbac/rbac.guard';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { SessionGuard } from '../session/session.guard';
import { LiveQuotesService, QUOTE_PERMISSION } from './live-quotes.service';
import type { QuoteRequest } from './quote-body-parser';
import { liveQuoteInput } from './quote-input';
import { QuotesErrorFilter } from './quotes-error.filter';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';

type ShopRequest = Request &
  Pick<QuoteRequest, 'quoteReceivedAt'> & {
    correlationId?: string;
    actorContext?: ActorContext;
    userId?: string;
    merchantId?: string;
    sessionId?: string;
  };

/** FEAT-QTE-01 A1: getLiveQuotes. A read: no Idempotency-Key, no persisted snapshot (QTE-03). */
@Controller('api/v1/shipping-options')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(QuotesErrorFilter)
export class LiveQuotesController {
  constructor(
    @Inject(LiveQuotesService) private readonly quotes: LiveQuotesService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @UseGuards(ShopLifecycleGuard)
  @Post('live-quotes')
  @HttpCode(200)
  @UseGuards(PermissionsGuard)
  @RequirePermissions(QUOTE_PERMISSION)
  async liveQuotes(
    @Body() body: unknown,
    @Req() req: ShopRequest
  ): Promise<components['schemas']['LiveQuoteResponse']> {
    const receivedAt = req.quoteReceivedAt ?? Date.now();
    const correlation_id = req.correlationId || normalizeCorrelationId();
    // Validation is in-memory and comes first: an invalid body is 400 whatever the time left.
    const input = liveQuoteInput(body);
    // D3: the budget counts from receipt, stamped before the guards' database reads, so guard time
    // counts too; a budget already spent (nothing left) answers 503 before any database work.
    this.quotes.remaining(receivedAt);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const { results, truncated } = await this.quotes.quote(
      actor,
      input,
      receivedAt,
      correlation_id
    );
    return { data: { results, truncated }, meta: { correlation_id } };
  }
}
