import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AuditRunsController } from './audit-runs.controller';
import { AuditRunsService } from './audit-runs.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [AuditRunsController],
  providers: [PrismaService, AuditRunsService],
})
export class AuditRunsModule {}
