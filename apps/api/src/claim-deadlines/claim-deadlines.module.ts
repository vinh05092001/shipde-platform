import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimDeadlinesController } from './claim-deadlines.controller';
import { ClaimDeadlinesService } from './claim-deadlines.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ClaimDeadlinesController],
  providers: [PrismaService, ClaimDeadlinesService],
})
export class ClaimDeadlinesModule {}
