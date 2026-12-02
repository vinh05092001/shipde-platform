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
    // D1: no CAR-04 consumer is deployed yet, so no environment can service a connection test.
    { provide: CAN_SERVICE_TEST, useValue: () => false },
    // FEAT-CAR-04 A1 (D4): GHN only, fails closed without a configured https endpoint.
    ConnectionTestService,
    { provide: CARRIER_PROBE, useFactory: () => GhnProbe.fromEnvironment() },
  ],
})
export class CarrierAccountsModule {}
