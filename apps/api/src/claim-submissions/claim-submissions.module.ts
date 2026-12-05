import { Module } from '@nestjs/common';
import { ClaimEvidenceModule } from '../claim-evidence/claim-evidence.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimSubmissionsController } from './claim-submissions.controller';
import { ClaimSubmissionsService } from './claim-submissions.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule, ClaimEvidenceModule],
  controllers: [ClaimSubmissionsController],
  providers: [ClaimSubmissionsService],
})
export class ClaimSubmissionsModule {}
