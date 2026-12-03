import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankMatchSuggestionsController } from './bank-match-suggestions.controller';
import { BankMatchSuggestionsService } from './bank-match-suggestions.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BankMatchSuggestionsController],
  providers: [PrismaService, BankMatchSuggestionsService],
})
export class BankMatchSuggestionsModule {}
