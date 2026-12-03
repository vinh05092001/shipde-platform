import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimSubmissionsController } from './claim-submissions.controller';
import { ClaimSubmissionsService } from './claim-submissions.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ClaimSubmissionsController],
  providers: [PrismaService, ClaimSubmissionsService],
})
export class ClaimSubmissionsModule {}
