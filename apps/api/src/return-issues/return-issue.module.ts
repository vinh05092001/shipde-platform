import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnIssueController } from './return-issue.controller';
import { ReturnIssueReadService } from './return-issue-read.service';
import { ReturnIssueService } from './return-issue.service';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [ReturnIssueController],
  providers: [ReturnIssueService, ReturnIssueReadService],
})
export class ReturnIssueModule {}
