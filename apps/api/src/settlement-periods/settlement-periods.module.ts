import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { PeriodTransitionsService } from './period-transitions.service';
import { SettlementPeriodsController } from './settlement-periods.controller';
import { SettlementPeriodsService } from './settlement-periods.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementPeriodsController],
  providers: [SettlementPeriodsService, PeriodTransitionsService],
})
export class SettlementPeriodsModule {}
