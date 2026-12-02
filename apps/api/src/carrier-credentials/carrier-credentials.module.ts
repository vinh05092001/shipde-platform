import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CredentialLifecycleController } from './credential-lifecycle.controller';
import { CredentialLifecycleService } from './credential-lifecycle.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CredentialLifecycleController],
  providers: [
    PrismaService,
    CredentialLifecycleService,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
  ],
})
export class CarrierCredentialsModule {}
