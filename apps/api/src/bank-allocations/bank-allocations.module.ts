import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AllocationListService } from './allocation-list.service';
import { AllocationReversalService } from './allocation-reversal.service';
import { BankAllocationsController } from './bank-allocations.controller';
import { BankAllocationsService } from './bank-allocations.service';

/** FEAT-BNK-03: confirmed many-to-many allocations of bank lines to carrier batches (A1), listed and reversed (A2). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BankAllocationsController],
  providers: [BankAllocationsService, AllocationListService, AllocationReversalService],
})
export class BankAllocationsModule {}
