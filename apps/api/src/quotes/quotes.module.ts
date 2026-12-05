import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_QUOTE_CLIENT, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { LiveQuotesController } from './live-quotes.controller';
import { QuoteComparisonController } from './quote-comparison.controller';
import { RoutingDecisionController } from './routing-decision.controller';
import { RoutingPolicyController } from './routing-policy.controller';
import { RoutingPolicyService } from './routing-policy.service';
import type { QuoteRequest } from './quote-body-parser';
import { FANOUT_LIMITS, LiveQuotesService } from './live-quotes.service';
import { DEFAULT_LIMITS } from './quote-fanout';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule, CarrierAddressMappingModule],
  controllers: [
    LiveQuotesController,
    QuoteComparisonController,
    RoutingDecisionController,
    RoutingPolicyController,
  ],
  providers: [
    LiveQuotesService,
    RoutingPolicyService,
    // D4: real adapters replace this binding; until then every account answers ADAPTER_UNAVAILABLE.
    { provide: CARRIER_QUOTE_CLIENT, useClass: UnconfiguredCarrierQuoteClient },
    { provide: FANOUT_LIMITS, useValue: DEFAULT_LIMITS },
  ],
})
export class QuotesModule implements NestModule {
  /** D3 backstop: stamps receipt before guards when the route-scoped body reader did not. */
  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: QuoteRequest, _res: unknown, next: () => void) => {
        req.quoteReceivedAt ??= Date.now();
        next();
      })
      .forRoutes(LiveQuotesController, QuoteComparisonController, RoutingDecisionController);
  }
}
