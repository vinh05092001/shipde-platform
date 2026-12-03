import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimEvidenceController } from './claim-evidence.controller';
import { ClaimEvidenceService } from './claim-evidence.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ClaimEvidenceController],
  providers: [PrismaService, ClaimEvidenceService],
})
export class ClaimEvidenceModule {}
