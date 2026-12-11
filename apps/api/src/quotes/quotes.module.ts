import { type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import type { AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { GhnClient } from '../ghn/ghn-client';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ViettelPostClient } from '../viettel-post/viettel-client';
import { CARRIER_QUOTE_CLIENT } from './carrier-quote-client';
import { dispatchCarrierQuotes } from './dispatch-carrier-quotes';
import { LiveQuotesController } from './live-quotes.controller';
import { QuoteComparisonController } from './quote-comparison.controller';
import { RoutingDecisionController } from './routing-decision.controller';
import { RoutingPolicyController } from './routing-policy.controller';
import { RoutingPolicyService } from './routing-policy.service';
import type { QuoteRequest } from './quote-body-parser';
import { FANOUT_LIMITS, LiveQuotesService } from './live-quotes.service';
import { DEFAULT_LIMITS } from './quote-fanout';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule, CarrierAddressMappingModule, GhnModule],
  controllers: [
    LiveQuotesController,
    QuoteComparisonController,
    RoutingDecisionController,
    RoutingPolicyController,
  ],
  providers: [
    LiveQuotesService,
    RoutingPolicyService,
    {
      provide: CARRIER_QUOTE_CLIENT,
      inject: [APP_CONFIG, GhnClient, ViettelPostClient],
      useFactory: (config: AppConfig, ghn: GhnClient | null, vtp: ViettelPostClient | null) =>
        dispatchCarrierQuotes(config.CARRIER_MODE, ghn, vtp),
    },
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
