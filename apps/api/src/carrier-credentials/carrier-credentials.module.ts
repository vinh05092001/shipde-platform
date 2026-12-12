import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CredentialExpiryMaintenance } from './credential-expiry-maintenance';
import { CredentialLifecycleController } from './credential-lifecycle.controller';
import { CredentialLifecycleService } from './credential-lifecycle.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CredentialLifecycleController],
  exports: [CredentialLifecycleService],
  providers: [
    CredentialLifecycleService,
    CredentialExpiryMaintenance,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
  ],
})
export class CarrierCredentialsModule {}
