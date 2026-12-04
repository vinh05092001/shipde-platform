import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BankMatchesController } from './bank-matches.controller';
import { BankMatchesService } from './bank-matches.service';
import { MatchListService } from './match-list.service';
import { ReferenceMatchesController } from './reference-matches.controller';
import { UnlinkService } from './unlink.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BankMatchesController, ReferenceMatchesController],
  providers: [BankMatchesService, MatchListService, UnlinkService],
})
export class BankMatchesModule {}
