import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAccountsController } from './carrier-accounts.controller';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierProfileService } from './carrier-profile.service';
import { CarrierVault } from './carrier-vault';
import { CARRIER_PROBE, GhnProbe } from './carrier-probe';
import { ConnectQueueConsumer } from './connect-consumer';
import { ConnectionTestController } from './connection-test.controller';
import { ConnectionTestService } from './connection-test.service';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';

@Module({
  imports: [RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [CarrierAccountsController, ConnectionTestController],
  providers: [
    PrismaService,
    CarrierAccountsService,
    CarrierProfileService,
    VerificationQueue,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
    // FEAT-CAR-04 A2 (D9): connect opens only where the queue consumer can test the account.
    ConnectQueueConsumer,
    {
      provide: CAN_SERVICE_TEST,
      // Carrier-aware: the consumer claims GHN only, so a GHTK connect stays 503 (CAR-02 D1/D14).
      useFactory: (consumer: ConnectQueueConsumer) => (carrierCode: string, environment: string) =>
        consumer.canServiceCarrier(carrierCode, environment),
      inject: [ConnectQueueConsumer],
    },
    // FEAT-CAR-04 A1 (D4): GHN only, fails closed without a configured https endpoint.
    ConnectionTestService,
    { provide: CARRIER_PROBE, useFactory: () => GhnProbe.fromEnvironment() },
  ],
})
export class CarrierAccountsModule {}
