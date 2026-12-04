import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankMatchSuggestionsController } from './bank-match-suggestions.controller';
import { BankMatchSuggestionsService } from './bank-match-suggestions.service';
import { SuggestionDecisionService } from './decision.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BankMatchSuggestionsController],
  providers: [BankMatchSuggestionsService, SuggestionDecisionService],
})
export class BankMatchSuggestionsModule {}
