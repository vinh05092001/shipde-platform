import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExpectedFeeController } from './expected-fee.controller';
import { ExpectedFeeService } from './expected-fee.service';
import { FeeDiscrepancyService } from './fee-discrepancy.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ExpectedFeeController],
  providers: [PrismaService, ExpectedFeeService, FeeDiscrepancyService],
})
export class ExpectedFeeModule {}
