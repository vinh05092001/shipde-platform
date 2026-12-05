import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StatementMatchController } from './statement-match.controller';
import { StatementMatchLinesService } from './statement-match-lines.service';
import { StatementMatchService } from './statement-match.service';

/** FEAT-MAT-01 A2/C1: statement line matching and its per-line read, apart from the A1 lookup. */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [StatementMatchController],
  providers: [StatementMatchService, StatementMatchLinesService],
})
export class StatementMatchModule {}
