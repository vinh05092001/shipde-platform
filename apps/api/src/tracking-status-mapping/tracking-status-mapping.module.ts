import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { TrackingStatusMappingController } from './tracking-status-mapping.controller';
import { TrackingStatusMappingService } from './tracking-status-mapping.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [TrackingStatusMappingController],
  providers: [TrackingStatusMappingService, PrismaService],
  exports: [TrackingStatusMappingService],
})
export class TrackingStatusMappingModule {}
