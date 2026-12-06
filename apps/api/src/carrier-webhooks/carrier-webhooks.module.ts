import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaModule } from '../prisma/prisma.module';
import { CarrierWebhooksController } from './carrier-webhooks.controller';
import { CarrierWebhooksService } from './carrier-webhooks.service';

@Module({
  imports: [AuthModule, PrismaModule],
  controllers: [CarrierWebhooksController],
  providers: [
    CarrierWebhooksService,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
  ],
})
export class CarrierWebhooksModule {}
