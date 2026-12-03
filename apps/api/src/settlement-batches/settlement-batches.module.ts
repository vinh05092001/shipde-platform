import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementBatchesController } from './settlement-batches.controller';
import { SettlementBatchesService } from './settlement-batches.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementBatchesController],
  providers: [SettlementBatchesService],
})
export class SettlementBatchesModule {}
