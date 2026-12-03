import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementThresholdsController } from './settlement-thresholds.controller';
import { SettlementThresholdsService } from './settlement-thresholds.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SettlementThresholdsController],
  providers: [PrismaService, SettlementThresholdsService],
})
export class SettlementThresholdsModule {}
