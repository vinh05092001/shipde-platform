import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodLedgerController } from './cod-ledger.controller';
import { CodLedgerService } from './cod-ledger.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CodLedgerController],
  providers: [CodLedgerService],
})
export class CodLedgerModule {}
