import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { QuoteSnapshotsService } from './quote-snapshots.service';

/** FEAT-QTE-03: imported by the quote selection step (A2); exposes no route of its own. */
@Module({
  providers: [PrismaService, QuoteSnapshotsService],
  exports: [QuoteSnapshotsService],
})
export class QuoteSnapshotsModule {}
