import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { MissingStatementSweepMaintenance } from './missing-statement-sweep.maintenance';

/** FEAT-MIS-02 A2: the scheduled re-evaluation sweep; no route. */
@Module({
  imports: [PrismaModule],
  providers: [MissingStatementSweepMaintenance],
})
export class MissingStatementSweepModule {}
