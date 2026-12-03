import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankMatchesController } from './bank-matches.controller';
import { BankMatchesService } from './bank-matches.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BankMatchesController],
  providers: [PrismaService, BankMatchesService],
})
export class BankMatchesModule {}
