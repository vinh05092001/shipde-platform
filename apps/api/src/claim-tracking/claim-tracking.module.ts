import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimTrackingController } from './claim-tracking.controller';
import { ClaimTrackingService } from './claim-tracking.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ClaimTrackingController],
  providers: [PrismaService, ClaimTrackingService],
})
export class ClaimTrackingModule {}
