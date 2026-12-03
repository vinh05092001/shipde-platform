import { Module } from '@nestjs/common';
import { CarrierHealthModule } from '../carrier-health/carrier-health.module';
import { CarrierIsolationModule } from '../carrier-isolation/carrier-isolation.module';
import { PrismaService } from '../prisma/prisma.service';
import { TrackingPoller } from './tracking-poller';
import { NoTrackingSource, TRACKING_SOURCE } from './tracking-source';

/**
 * FEAT-TRK-02 tracking polling/backfill. No route: a scheduled system job. The shared isolation
 * service keeps one circuit per account across every carrier feature in this process.
 */
@Module({
  imports: [CarrierIsolationModule, CarrierHealthModule],
  providers: [
    PrismaService,
    TrackingPoller,
    { provide: TRACKING_SOURCE, useClass: NoTrackingSource },
  ],
  exports: [TrackingPoller],
})
export class TrackingPollModule {}
