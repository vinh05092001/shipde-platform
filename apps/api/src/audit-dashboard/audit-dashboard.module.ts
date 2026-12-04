import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AuditDashboardController } from './audit-dashboard.controller';
import { AuditDashboardService } from './audit-dashboard.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [AuditDashboardController],
  providers: [AuditDashboardService],
})
export class AuditDashboardModule {}
