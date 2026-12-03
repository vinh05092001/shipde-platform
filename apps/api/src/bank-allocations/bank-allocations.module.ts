import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankAllocationsController } from './bank-allocations.controller';
import { BankAllocationsService } from './bank-allocations.service';

/** FEAT-BNK-03 A1: confirmed many-to-many allocations of bank lines to carrier batches. */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BankAllocationsController],
  providers: [PrismaService, BankAllocationsService],
})
export class BankAllocationsModule {}
