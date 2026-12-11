import { Module } from '@nestjs/common';
import { ClaimEvidenceModule } from '../claim-evidence/claim-evidence.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimSubmissionsController } from './claim-submissions.controller';
import { ClaimIntakeController } from './claim-intake.controller';
import { ClaimIntakeService } from './claim-intake.service';
import { ClaimSubmissionsService } from './claim-submissions.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule, ClaimEvidenceModule],
  controllers: [ClaimSubmissionsController, ClaimIntakeController],
  providers: [ClaimSubmissionsService, ClaimIntakeService],
})
export class ClaimSubmissionsModule {}
