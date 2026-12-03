import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { TrackingStatusMappingController } from './tracking-status-mapping.controller';
import { TrackingStatusMappingService } from './tracking-status-mapping.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [TrackingStatusMappingController],
  providers: [TrackingStatusMappingService],
  exports: [TrackingStatusMappingService],
})
export class TrackingStatusMappingModule {}
