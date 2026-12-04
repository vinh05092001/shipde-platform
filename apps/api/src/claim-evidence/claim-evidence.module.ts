import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimEvidenceController } from './claim-evidence.controller';
import { ClaimEvidenceService } from './claim-evidence.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimEvidenceController],
  providers: [ClaimEvidenceService],
  exports: [ClaimEvidenceService],
})
export class ClaimEvidenceModule {}
