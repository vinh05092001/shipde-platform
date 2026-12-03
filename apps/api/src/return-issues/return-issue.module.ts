import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnIssueController } from './return-issue.controller';
import { ReturnIssueService } from './return-issue.service';

@Module({
  imports: [SessionModule, RbacModule],
  controllers: [ReturnIssueController],
  providers: [PrismaService, ReturnIssueService],
})
export class ReturnIssueModule {}
