import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementBatchesController } from './settlement-batches.controller';
import { SettlementBatchesService } from './settlement-batches.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SettlementBatchesController],
  providers: [PrismaService, SettlementBatchesService],
})
export class SettlementBatchesModule {}
