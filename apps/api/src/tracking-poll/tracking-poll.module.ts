import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CarrierHealthModule } from '../carrier-health/carrier-health.module';
import { CarrierIsolationModule } from '../carrier-isolation/carrier-isolation.module';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { GhnTrackingSource } from './ghn-tracking-source';
import { TrackingPoller } from './tracking-poller';
import { NoTrackingSource, TRACKING_SOURCE } from './tracking-source';

/**
 * FEAT-TRK-02 tracking polling/backfill. No route: a scheduled system job. The shared isolation
 * service keeps one circuit per account across every carrier feature in this process. A2 (D12)
 * binds the GHN adapter when a GHN endpoint and the vault key are configured, else no source.
 */
@Module({
  imports: [PrismaModule, CarrierIsolationModule, CarrierHealthModule, CarrierCapabilitiesModule],
  providers: [
    TrackingPoller,
    {
      provide: TRACKING_SOURCE,
      inject: [PrismaService, CapabilityRegistry],
      useFactory: (db: PrismaService, registry: CapabilityRegistry) => {
        const ghn = GhnTrackingSource.fromEnvironment(db, registry, CarrierVault.fromEnvironment());
        return ghn.carriers.length > 0 ? ghn : new NoTrackingSource();
      },
    },
  ],
  exports: [TrackingPoller],
})
export class TrackingPollModule {}
