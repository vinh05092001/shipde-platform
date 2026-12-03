import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';
import { UsageStatementController } from './usage-statement.controller';
import { UsageStatementService } from './usage-statement.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BillingController, UsageStatementController],
  providers: [PrismaService, BillingService, UsageStatementService],
})
export class BillingModule {}
