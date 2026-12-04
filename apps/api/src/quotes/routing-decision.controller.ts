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
import { compareQuotes } from './quote-comparison';
import { decideRoute } from './routing-decision';
import { routingDecisionInput } from './routing-input';
import { QuotesErrorFilter } from './quotes-error.filter';

type ShopRequest = Request &
  Pick<QuoteRequest, 'quoteReceivedAt'> & {
    correlationId?: string;
    actorContext?: ActorContext;
    userId?: string;
    merchantId?: string;
    sessionId?: string;
  };

/**
 * FEAT-SEL-03 A1: decideRoute. The compareQuotes read (QTE-01 guards, scope and budget), then the
 * routing policy picks one bookable option with a deterministic fallback chain, honouring an
 * eligible override. A read: no shipment is booked and nothing is stored (D1, D5).
 */
@Controller('api/v1/shipping-options')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(QuotesErrorFilter)
export class RoutingDecisionController {
  constructor(
    @Inject(LiveQuotesService) private readonly quotes: LiveQuotesService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @Post('routing-decision')
  @HttpCode(200)
  @UseGuards(PermissionsGuard)
  @RequirePermissions(QUOTE_PERMISSION)
  async decide(
    @Body() body: unknown,
    @Req() req: ShopRequest
  ): Promise<components['schemas']['RoutingDecisionResponse']> {
    const receivedAt = req.quoteReceivedAt ?? Date.now();
    const correlation_id = req.correlationId || normalizeCorrelationId();
    const input = routingDecisionInput(body);
    this.quotes.remaining(receivedAt);
    const actor = req.actorContext ?? (await this.rbac.resolveActorFromSession(req));
    if (!actor?.merchantId) {
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    }
    const { results, truncated } = await this.quotes.quote(
      actor,
      input.quote,
      receivedAt,
      correlation_id
    );
    // SEL-01 D2: eligibility (AVAILABLE, unexpired) is judged once, after every carrier answered.
    const comparedAt = Date.now();
    const { options } = compareQuotes(results, comparedAt);
    return {
      data: {
        results,
        truncated,
        compared_at: new Date(comparedAt).toISOString(),
        decision: decideRoute(options, input.strategy, input.override),
      },
      meta: { correlation_id },
    };
  }
}
