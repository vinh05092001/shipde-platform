import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BatchDrillDownController } from './batch-drill-down.controller';
import { BatchDrillDownService } from './batch-drill-down.service';

/** FEAT-REP-01 A2: settlement batch line drill-down (read-only). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BatchDrillDownController],
  providers: [BatchDrillDownService],
})
export class BatchDrillDownModule {}
