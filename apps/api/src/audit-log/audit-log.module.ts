import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AuditLogController } from './audit-log.controller';
import { AuditLogService } from './audit-log.service';
import { SupportAuditLogController } from './support-audit-log.controller';
import { SupportAuditLogService } from './support-audit-log.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [AuditLogController, SupportAuditLogController],
  providers: [AuditLogService, SupportAuditLogService],
})
export class AuditLogModule {}
