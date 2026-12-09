import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { CarrierHealthModule } from '../carrier-health/carrier-health.module';
import { CarrierIsolationModule } from '../carrier-isolation/carrier-isolation.module';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { PrismaService } from '../prisma/prisma.service';
import { SessionModule } from '../session/session.module';
import { GhnTrackingSource } from './ghn-tracking-source';
import { GhnModule } from '../ghn/ghn.module';
import { JtClient } from '../jt/jt-client';
import { withJtTracking } from '../jt/jt-trace';
import { TrackingReconcileController } from './reconcile.controller';
import { TrackingReconcileService } from './reconcile.service';
import { TrackingPoller } from './tracking-poller';
import { NoTrackingSource, TRACKING_SOURCE } from './tracking-source';

/**
 * FEAT-TRK-02 tracking polling/backfill: a scheduled system job, plus the A2b platform-operator
 * reconciliation command for one shop. The shared isolation service keeps one circuit per account
 * across every carrier feature in this process. A2 (D12) binds the GHN adapter when a GHN endpoint
 * and the vault key are configured, else no source.
 */
@Module({
  imports: [
    GhnModule,
    PrismaModule,
    SessionModule,
    CarrierIsolationModule,
    CarrierHealthModule,
    CarrierCapabilitiesModule,
  ],
  controllers: [TrackingReconcileController],
  providers: [
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
    TrackingPoller,
    TrackingReconcileService,
    {
      provide: TRACKING_SOURCE,
      inject: [PrismaService, CapabilityRegistry, CarrierVault, JtClient],
      useFactory: (
        db: PrismaService,
        registry: CapabilityRegistry,
        vault: CarrierVault,
        jt: JtClient | null
      ) => {
        const ghn = GhnTrackingSource.fromEnvironment(db, registry, vault);
        return withJtTracking(
          ghn.carriers.length > 0 ? ghn : new NoTrackingSource(),
          jt,
          vault.ready
        );
      },
    },
  ],
  exports: [TrackingPoller],
})
export class TrackingPollModule {}
