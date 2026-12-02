import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_QUOTE_CLIENT, UnconfiguredCarrierQuoteClient } from './carrier-quote-client';
import { LiveQuotesController } from './live-quotes.controller';
import { FANOUT_LIMITS, LiveQuotesService } from './live-quotes.service';
import { DEFAULT_LIMITS } from './quote-fanout';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [LiveQuotesController],
  providers: [
    PrismaService,
    LiveQuotesService,
    // D4: real adapters replace this binding; until then every account answers ADAPTER_UNAVAILABLE.
    { provide: CARRIER_QUOTE_CLIENT, useClass: UnconfiguredCarrierQuoteClient },
    { provide: FANOUT_LIMITS, useValue: DEFAULT_LIMITS },
  ],
})
export class QuotesModule {}
