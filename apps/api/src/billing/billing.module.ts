import { Module } from '@nestjs/common';
import { AdminAuthGuard } from '../auth/admin-auth.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { UsageAdjustmentController } from './usage-adjustment.controller';
import { UsageAdjustmentService } from './usage-adjustment.service';
import { UsageStatementController } from './usage-statement.controller';
import { UsageStatementService } from './usage-statement.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BillingController, UsageStatementController, UsageAdjustmentController],
  providers: [AdminAuthGuard, BillingService, UsageStatementService, UsageAdjustmentService],
})
export class BillingModule {}
