import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import { CarrierWebhooksController } from './carrier-webhooks.controller';
import { CarrierWebhooksService } from './carrier-webhooks.service';

@Module({
  controllers: [CarrierWebhooksController],
  providers: [
    PrismaService,
    CarrierWebhooksService,
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
  ],
})
export class CarrierWebhooksModule {}
