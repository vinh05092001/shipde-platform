import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAccountsController } from './carrier-accounts.controller';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierProfileService } from './carrier-profile.service';
import { ConnectQueueConsumer } from './connect-consumer';
import { ConnectionTestController } from './connection-test.controller';
import { ConnectionTestService } from './connection-test.service';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';

@Module({
  imports: [GhnModule, PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [CarrierAccountsController, ConnectionTestController],
  providers: [
    CarrierAccountsService,
    CarrierProfileService,
    VerificationQueue,
    // FEAT-CAR-04 A2 (D9): connect opens only where the queue consumer can test the account.
    ConnectQueueConsumer,
    {
      provide: CAN_SERVICE_TEST,
      // Carrier-aware: the consumer claims GHN only, so a GHTK connect stays 503 (CAR-02 D1/D14).
      useFactory: (consumer: ConnectQueueConsumer) => (carrierCode: string, environment: string) =>
        consumer.canServiceCarrier(carrierCode, environment),
      inject: [ConnectQueueConsumer],
    },
    ConnectionTestService,
  ],
})
export class CarrierAccountsModule {}
