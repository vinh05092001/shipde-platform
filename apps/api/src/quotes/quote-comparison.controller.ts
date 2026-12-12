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
import { CarrierPerformanceService } from '../carrier-performance/carrier-performance.service';
import { quoteReliability } from './quote-reliability';
import { compareRouteQuotes } from './quote-handoff';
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

/**
 * FEAT-SEL-01 A1: compareQuotes. The same read as getLiveQuotes (QTE-01 guards, scope and budget),
 * with each bookable option badged cheapest, fastest or balanced. Nothing is chosen or stored:
 * routing is FEAT-SEL-03 and snapshots FEAT-QTE-03.
 */
@Controller('api/v1/shipping-options')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(QuotesErrorFilter)
export class QuoteComparisonController {
  constructor(
    @Inject(CarrierPerformanceService) private readonly performance: CarrierPerformanceService,
    @Inject(LiveQuotesService) private readonly quotes: LiveQuotesService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @UseGuards(ShopLifecycleGuard)
  @Post('comparison')
  @HttpCode(200)
  @UseGuards(PermissionsGuard)
  @RequirePermissions(QUOTE_PERMISSION)
  async compare(
    @Body() body: unknown,
    @Req() req: ShopRequest
  ): Promise<components['schemas']['QuoteComparisonResponse']> {
    const receivedAt = req.quoteReceivedAt ?? Date.now();
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const input = liveQuoteInput(body);
    this.quotes.remaining(receivedAt);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const {
      results,
      truncated,
      receipts,
      snapshot: counts,
    } = await this.quotes.quote(actor, input, receivedAt, correlation_id, (tx) =>
      this.performance.settledByCarrier(tx, actor)
    );
    // D2: expiry is judged once, after every carrier has answered.
    const comparedAt = Date.now();
    const comparison = compareRouteQuotes(results, comparedAt, receipts);
    const missing = counts === null ? null : { delivered: 0, settled: 0 };
    const options = comparison.options.map((option) => ({
      ...option,
      reliability: quoteReliability(counts?.get(option.carrier_code) ?? missing),
    }));
    return {
      data: {
        results: comparison.results,
        truncated,
        compared_at: new Date(comparedAt).toISOString(),
        history: comparison.history,
        options,
      },
      meta: { correlation_id },
    };
  }
}
