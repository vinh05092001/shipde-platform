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
import {
  balancedWeights,
  readRoutingSettings,
  routeStrategy,
  weightsUsed,
} from './routing-settings';
import { QuotesErrorFilter } from './quotes-error.filter';
import { ShopLifecycleGuard } from '../shop-lifecycle/shop-lifecycle.guard';
import { requireCapability } from '../auth/capability-gate';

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
 * eligible override. A read: no shipment is booked and nothing is stored (D1, D5). A2: without a
 * `strategy` the shop's enabled policy decides, and BALANCED is scored with the shop's SEL-02
 * weights, both read in the eligibility snapshot before any carrier is asked (D9, D10).
 */
@Controller('api/v1/shipping-options')
@UseGuards(RbacSeedGuard, SessionGuard)
@UseFilters(QuotesErrorFilter)
export class RoutingDecisionController {
  constructor(
    @Inject(LiveQuotesService) private readonly quotes: LiveQuotesService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  @UseGuards(ShopLifecycleGuard)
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
    const merchantId = actor.merchantId;
    const { results, truncated, snapshot } = await this.quotes.quote(
      actor,
      input.quote,
      receivedAt,
      correlation_id,
      async (tx) => {
        // FEAT-ADM-06 D4: without a strategy the shop policy would decide automatically, which
        // needs AUTO_ROUTING; an operator-chosen strategy is not an automatic decision.
        if (!input.strategy) await requireCapability(tx, merchantId, 'AUTO_ROUTING', actor);
        const settings = await readRoutingSettings(tx, merchantId);
        return { weights: settings.weights, ...routeStrategy(input.strategy, settings.policy) };
      }
    );
    // SEL-01 D2: eligibility (AVAILABLE, unexpired) is judged once, after every carrier answered.
    const comparedAt = Date.now();
    const { options } = compareQuotes(results, comparedAt, balancedWeights(snapshot.weights));
    return {
      data: {
        results,
        truncated,
        compared_at: new Date(comparedAt).toISOString(),
        decision: {
          ...decideRoute(options, snapshot.strategy, input.override),
          policy: snapshot.policy,
          weights: weightsUsed(snapshot.weights),
        },
      },
      meta: { correlation_id },
    };
  }
}
