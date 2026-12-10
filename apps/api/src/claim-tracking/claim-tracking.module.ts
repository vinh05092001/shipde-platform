import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimQueueController } from './claim-queue.controller';
import { ClaimQueueService } from './claim-queue.service';
import { ClaimTrackingMaintenance } from './claim-tracking-maintenance';
import { ClaimTrackingReadService } from './claim-tracking-read.service';
import { ClaimTrackingController } from './claim-tracking.controller';
import { ClaimTrackingService } from './claim-tracking.service';

/** FEAT-CLM-04: tracking steps (A1), the timeline read and the EVT-COM-09-14 producer (A2). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimTrackingController, ClaimQueueController],
  providers: [
    ClaimQueueService,
    ClaimTrackingService,
    ClaimTrackingReadService,
    ClaimTrackingMaintenance,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class ClaimTrackingModule {}
