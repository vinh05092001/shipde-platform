import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BillingMatchController, RenewalController, SepayController } from './renewal.controller';
import { RenewalService } from './renewal.service';
import { SepayService } from './sepay.service';
import { RenewalMaintenance } from './renewal-maintenance';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { UsageAdjustmentController } from './usage-adjustment.controller';
import { UsageAdjustmentService } from './usage-adjustment.service';
import { UsageStatementController } from './usage-statement.controller';
import { UsageStatementService } from './usage-statement.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [
    BillingMatchController,
    RenewalController,
    SepayController,
    BillingController,
    UsageStatementController,
    UsageAdjustmentController,
  ],
  providers: [
    AdminAuthGuard,
    RenewalService,
    SepayService,
    RenewalMaintenance,
    BillingService,
    UsageStatementService,
    UsageAdjustmentService,
  ],
})
export class BillingModule {}
