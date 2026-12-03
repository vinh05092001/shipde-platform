import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementPeriodsController } from './settlement-periods.controller';
import { SettlementPeriodsService } from './settlement-periods.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementPeriodsController],
  providers: [SettlementPeriodsService],
})
export class SettlementPeriodsModule {}
