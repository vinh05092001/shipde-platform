import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { CarrierWebhookProcessor } from './webhook-processor';

/**
 * FEAT-TRK-01 processing slice: the stored-delivery processor, kept apart from the public receiver
 * module so the receiver can be tested and scaled without starting the background loop.
 */
@Module({
  imports: [PrismaModule],
  providers: [CarrierWebhookProcessor, { provide: APP_CONFIG, useFactory: () => validateConfig() }],
  exports: [CarrierWebhookProcessor],
})
export class CarrierWebhookProcessingModule {}
