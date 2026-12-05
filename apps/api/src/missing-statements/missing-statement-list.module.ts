import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { MissingStatementListController } from './missing-statement-list.controller';
import { MissingStatementListService } from './missing-statement-list.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [MissingStatementListController],
  providers: [MissingStatementListService],
})
export class MissingStatementListModule {}
