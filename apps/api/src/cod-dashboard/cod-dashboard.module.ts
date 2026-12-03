import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodDashboardController } from './cod-dashboard.controller';
import { CodDashboardService } from './cod-dashboard.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CodDashboardController],
  providers: [CodDashboardService, PrismaService],
})
export class CodDashboardModule {}
