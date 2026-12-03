import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { FindingCasesController } from './finding-cases.controller';
import { FindingCasesService } from './finding-cases.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [FindingCasesController],
  providers: [FindingCasesService],
})
export class FindingCasesModule {}
