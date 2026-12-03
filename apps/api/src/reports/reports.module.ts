import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { DashboardController } from './dashboard.controller';
import { DashboardService } from './dashboard.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [DashboardController],
  providers: [PrismaService, DashboardService],
})
export class ReportsModule {}
