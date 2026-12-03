import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodLedgerController } from './cod-ledger.controller';
import { CodLedgerService } from './cod-ledger.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CodLedgerController],
  providers: [CodLedgerService, PrismaService],
})
export class CodLedgerModule {}
