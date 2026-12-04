import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StatementMatchController } from './statement-match.controller';
import { StatementMatchService } from './statement-match.service';

/** FEAT-MAT-01 A2: statement line matching, apart from the A1 single lookup module. */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [StatementMatchController],
  providers: [StatementMatchService],
})
export class StatementMatchModule {}
