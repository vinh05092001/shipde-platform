import { Module } from '@nestjs/common';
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
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [QuoteSnapshotsController],
  providers: [
    QuoteSnapshotsService,
    QuoteSelectionAccess,
    QuoteSelectionService,
    // D12: real adapters (CAR-04) replace this binding; until then every capture is unavailable.
    { provide: QUOTE_CAPTURE_CLIENT, useClass: UnconfiguredQuoteCaptureClient },
    // The QTE-01 per-account ceiling.
    { provide: CAPTURE_TIMEOUT_MS, useValue: DEFAULT_LIMITS.accountTimeoutMs },
  ],
  exports: [QuoteSnapshotsService],
})
export class QuoteSnapshotsModule {}
