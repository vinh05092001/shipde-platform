import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAccountsController } from './carrier-accounts.controller';
import { CarrierAccountsService } from './carrier-accounts.service';
import { CarrierProfileService } from './carrier-profile.service';
import { CarrierVault } from './carrier-vault';
import { CAN_SERVICE_TEST, VerificationQueue } from './verification-queue';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierAccountsController],
  providers: [
    PrismaService,
    CarrierAccountsService,
    CarrierProfileService,
    VerificationQueue,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
    // D1: no CAR-04 consumer is deployed yet, so no environment can service a connection test.
    { provide: CAN_SERVICE_TEST, useValue: () => false },
  ],
})
export class CarrierAccountsModule {}
