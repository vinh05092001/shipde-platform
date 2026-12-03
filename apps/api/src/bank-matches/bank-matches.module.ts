import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankMatchesController } from './bank-matches.controller';
import { BankMatchesService } from './bank-matches.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BankMatchesController],
  providers: [BankMatchesService],
})
export class BankMatchesModule {}
