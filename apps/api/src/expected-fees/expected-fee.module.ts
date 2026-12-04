import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExpectedFeeController } from './expected-fee.controller';
import { ExpectedFeeService } from './expected-fee.service';
import { FeeDiscrepancyService } from './fee-discrepancy.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ExpectedFeeController],
  providers: [ExpectedFeeService, FeeDiscrepancyService],
})
export class ExpectedFeeModule {}
