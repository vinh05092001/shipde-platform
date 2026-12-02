import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { TrackingController } from './tracking.controller';
import { TrackingService } from './tracking.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [TrackingController],
  providers: [PrismaService, TrackingService],
})
export class TrackingModule {}
