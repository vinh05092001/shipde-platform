import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { AuthModule } from '../auth/auth.module';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierWebhookSecretController } from './carrier-webhook-secret.controller';
import { CarrierWebhookSecretService } from './carrier-webhook-secret.service';
import { CarrierWebhooksController } from './carrier-webhooks.controller';
import { CarrierWebhooksService } from './carrier-webhooks.service';

@Module({
  imports: [GhnModule, AuthModule, PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierWebhooksController, CarrierWebhookSecretController],
  providers: [
    CarrierWebhooksService,
    CarrierWebhookSecretService,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
  ],
})
export class CarrierWebhooksModule {}
