import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimTrackingController } from './claim-tracking.controller';
import { ClaimTrackingService } from './claim-tracking.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimTrackingController],
  providers: [ClaimTrackingService],
})
export class ClaimTrackingModule {}
