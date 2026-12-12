import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { GhnClient } from '../ghn/ghn-client';
import { GhnModule } from '../ghn/ghn.module';
import { PrismaService } from '../prisma/prisma.service';
import {
  CARRIER_ADDRESS_READER,
  type CarrierAddressReader,
} from '../carrier-address-mapping/carrier-address-gate';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import { quoteAddresses } from '../quotes/quote-address';
import { GhnQuoteCapture } from './ghn-capture';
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
      inject: [GhnClient, PrismaService, CARRIER_ADDRESS_READER, CarrierVault],
      useFactory: (
        ghn: GhnClient | null,
        db: PrismaService,
        reader: CarrierAddressReader,
        vault: CarrierVault
      ) =>
        ghn && vault.ready
          ? new GhnQuoteCapture(ghn, (account, request, pickupSource) =>
              db.$transaction(
                async (tx) =>
                  (
                    await quoteAddresses(reader, tx, [account], request, new Date(), pickupSource)
                  ).get(account.carrier_code),
                { isolationLevel: 'RepeatableRead' }
              )
            )
          : new UnconfiguredQuoteCaptureClient(),
    },
    // The QTE-01 per-account ceiling.
    { provide: CAPTURE_TIMEOUT_MS, useValue: DEFAULT_LIMITS.accountTimeoutMs },
  ],
  exports: [QuoteSnapshotsService],
})
export class QuoteSnapshotsModule {}
