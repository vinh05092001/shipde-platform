import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AuditDashboardController } from './audit-dashboard.controller';
import { AuditDashboardService } from './audit-dashboard.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [AuditDashboardController],
  providers: [AuditDashboardService, PrismaService],
})
export class AuditDashboardModule {}
