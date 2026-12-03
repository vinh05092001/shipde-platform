import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { QuoteSnapshotsService } from './quote-snapshots.service';

/** FEAT-QTE-03: imported by the quote selection step (A2); exposes no route of its own. */
@Module({
  imports: [PrismaModule],
  providers: [QuoteSnapshotsService],
  exports: [QuoteSnapshotsService],
})
export class QuoteSnapshotsModule {}
