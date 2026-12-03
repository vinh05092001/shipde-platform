import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementThresholdsController } from './settlement-thresholds.controller';
import { SettlementThresholdsService } from './settlement-thresholds.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementThresholdsController],
  providers: [SettlementThresholdsService],
})
export class SettlementThresholdsModule {}
