import { Module } from '@nestjs/common';
import { PlatformSettingsModule } from '../platform-settings/platform-settings.module';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierStationsService } from '../ghn/carrier-stations.service';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAccountsController } from './carrier-accounts.controller';
import { GhnLinkController } from './ghn-link.controller';
import { GhnLinkService, GHN_AFFILIATE_CLIENT } from './ghn-link.service';
import { GhnAffiliate } from '../ghn/ghn-affiliate';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierProfileService } from './carrier-profile.service';
import { ConnectQueueConsumer } from './connect-consumer';
import { ConnectionTestController } from './connection-test.controller';
import { ConnectionTestService } from './connection-test.service';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';

import { CarrierCredentialsModule } from '../carrier-credentials/carrier-credentials.module';
import { SupportCarrierAccountsController } from './support-carrier-accounts.controller';
import { SupportCarrierProbe } from './support-carrier-probe';

@Module({
  imports: [
    CarrierCredentialsModule,
    PlatformSettingsModule,
    GhnModule,
    PrismaModule,
    RbacModule,
    SessionModule,
    CarrierCapabilitiesModule,
  ],
  controllers: [
    SupportCarrierAccountsController,
    GhnLinkController,
    CarrierAccountsController,
    ConnectionTestController,
  ],
  providers: [
    SupportCarrierProbe,
    CarrierStationsService,
    CarrierAccountsService,
    GhnLinkService,
    { provide: GHN_AFFILIATE_CLIENT, useValue: (base: string) => new GhnAffiliate(base) },
    CarrierProfileService,
    VerificationQueue,
    // FEAT-CAR-04 A2 (D9): connect opens only where the queue consumer can test the account.
    ConnectQueueConsumer,
    {
      provide: CAN_SERVICE_TEST,
      // Queue only accounts this consumer can authenticate in the selected environment.
      useFactory: (consumer: ConnectQueueConsumer) => (carrierCode: string, environment: string) =>
        consumer.canServiceCarrier(carrierCode, environment),
      inject: [ConnectQueueConsumer],
    },
    ConnectionTestService,
  ],
})
export class CarrierAccountsModule {}
