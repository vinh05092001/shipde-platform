import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodDashboardController } from './cod-dashboard.controller';
import { CodDashboardService } from './cod-dashboard.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CodDashboardController],
  providers: [CodDashboardService],
})
export class CodDashboardModule {}
