import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementOpeningCarryService } from './settlement-opening-carry.service';
import { SettlementThresholdApprovalService } from './settlement-threshold-approval.service';
import {
  OpeningCarryDiscoveryGuard,
  SettlementThresholdsController,
} from './settlement-thresholds.controller';
import { SettlementThresholdsService } from './settlement-thresholds.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementThresholdsController],
  providers: [
    OpeningCarryDiscoveryGuard,
    SettlementThresholdsService,
    SettlementThresholdApprovalService,
    SettlementOpeningCarryService,
  ],
})
export class SettlementThresholdsModule {}
