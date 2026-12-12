import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { GhnClient } from '../ghn/ghn-client';
import { GhnModule } from '../ghn/ghn.module';
import { GhtkClient } from '../ghtk/ghtk-client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_ADDRESS_READER,
  type CarrierAddressReader,
} from '../carrier-address-mapping/carrier-address-gate';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import type { QuoteAccount } from '../quotes/carrier-quote-client';
import type { LiveQuoteRequest } from '../quotes/quote-input';
import { quoteAddresses } from '../quotes/quote-address';
import { GhnQuoteCapture } from './ghn-capture';
import { GhtkQuoteCapture } from './ghtk-capture';
import { PrismaModule } from '../prisma/prisma.module';
import { DEFAULT_LIMITS } from '../quotes/quote-fanout';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import {
  CAPTURE_TIMEOUT_MS,
  QUOTE_CAPTURE_CLIENT,
  UnconfiguredQuoteCaptureClient,
} from './quote-capture-client';
import { QuoteSelectionAccess } from './quote-selection-access';
import { QuoteSelectionService } from './quote-selection.service';
import { QuoteSnapshotsController } from './quote-snapshots.controller';
import { QuoteSnapshotsService } from './quote-snapshots.service';

/** FEAT-QTE-03: the snapshot store (A1) and the selection and read routes (A2). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule, GhnModule, CarrierAddressMappingModule],
  controllers: [QuoteSnapshotsController],
  providers: [
    QuoteSnapshotsService,
    QuoteSelectionAccess,
    QuoteSelectionService,
    {
      provide: QUOTE_CAPTURE_CLIENT,
      inject: [GhnClient, GhtkClient, PrismaService, CARRIER_ADDRESS_READER, CarrierVault],
      useFactory: (
        ghn: GhnClient | null,
        ghtk: GhtkClient | null,
        db: PrismaService,
        reader: CarrierAddressReader,
        vault: CarrierVault
      ) => {
        const unavailable = new UnconfiguredQuoteCaptureClient();
        if (!vault.ready || (!ghn && !ghtk)) return unavailable;
        const addresses = (account: QuoteAccount, request: LiveQuoteRequest) =>
          db.$transaction(
            async (tx) =>
              (await quoteAddresses(reader, tx, [account], request, new Date())).get(
                account.carrier_code
              ),
            { isolationLevel: 'RepeatableRead' }
          );
        const captures = {
          GHN: ghn && new GhnQuoteCapture(ghn, addresses),
          GHTK: ghtk && new GhtkQuoteCapture(ghtk, addresses),
        };
        return {
          async capture(account, request, serviceCode, signal) {
            signal.throwIfAborted();
            if (account.carrier_code !== 'GHN' && account.carrier_code !== 'GHTK')
              return { kind: 'UNSUPPORTED', reason_code: 'CAPTURE_NOT_IMPLEMENTED' };
            const carrier = captures[account.carrier_code];
            return carrier
              ? carrier.capture(account, request, serviceCode, signal)
              : unavailable.capture();
          },
        } satisfies import('./quote-capture-client').QuoteCaptureClient;
      },
    },
    // The QTE-01 per-account ceiling.
    { provide: CAPTURE_TIMEOUT_MS, useValue: DEFAULT_LIMITS.accountTimeoutMs },
  ],
  exports: [QuoteSnapshotsService],
})
export class QuoteSnapshotsModule {}
