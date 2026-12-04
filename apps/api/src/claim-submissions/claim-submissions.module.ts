import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimSubmissionsController } from './claim-submissions.controller';
import { ClaimSubmissionsService } from './claim-submissions.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimSubmissionsController],
  providers: [ClaimSubmissionsService],
})
export class ClaimSubmissionsModule {}
