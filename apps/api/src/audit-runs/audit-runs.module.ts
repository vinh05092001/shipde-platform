import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AuditRunsController } from './audit-runs.controller';
import { AuditRunsService } from './audit-runs.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [AuditRunsController],
  providers: [AuditRunsService],
})
export class AuditRunsModule {}
