import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { PeriodTransitionsService } from './period-transitions.service';
import { SettlementPeriodsController } from './settlement-periods.controller';
import { SettlementPeriodsService } from './settlement-periods.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SettlementPeriodsController],
  providers: [PrismaService, SettlementPeriodsService, PeriodTransitionsService],
})
export class SettlementPeriodsModule {}
