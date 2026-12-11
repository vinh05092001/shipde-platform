import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BatchConclusionController } from './batch-conclusion.controller';
import { BatchConclusionService } from './batch-conclusion.service';
import { BatchWaybillsController } from './batch-waybills.controller';
import { BatchWaybillsService } from './batch-waybills.service';
import { SettlementBatchesController } from './settlement-batches.controller';
import { SettlementBatchesService } from './settlement-batches.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementBatchesController, BatchWaybillsController, BatchConclusionController],
  providers: [SettlementBatchesService, BatchWaybillsService, BatchConclusionService],
})
export class SettlementBatchesModule {}
