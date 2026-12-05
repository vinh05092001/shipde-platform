import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StatusMappingPublishController } from './publish.controller';
import { StatusMappingPublishService } from './publish.service';
import { TrackingStatusMappingController } from './tracking-status-mapping.controller';
import { TrackingStatusMappingService } from './tracking-status-mapping.service';
import { UnmappedQueueController } from './unmapped-queue.controller';
import { UnmappedQueueService } from './unmapped-queue.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [
    TrackingStatusMappingController,
    StatusMappingPublishController,
    UnmappedQueueController,
  ],
  providers: [TrackingStatusMappingService, StatusMappingPublishService, UnmappedQueueService],
  exports: [TrackingStatusMappingService],
})
export class TrackingStatusMappingModule {}
