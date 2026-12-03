import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CasePeriodsController } from './case-periods.controller';
import { CasePeriodsService } from './case-periods.service';
import { FindingCasesController } from './finding-cases.controller';
import { FindingCasesService } from './finding-cases.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [FindingCasesController, CasePeriodsController],
  providers: [PrismaService, FindingCasesService, CasePeriodsService],
})
export class FindingCasesModule {}
