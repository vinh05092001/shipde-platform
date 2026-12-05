import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimDeadlineRecordService } from './claim-deadline-record.service';
import { ClaimDeadlinesController } from './claim-deadlines.controller';
import { ClaimDeadlinesService } from './claim-deadlines.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimDeadlinesController],
  providers: [ClaimDeadlinesService, ClaimDeadlineRecordService],
})
export class ClaimDeadlinesModule {}
