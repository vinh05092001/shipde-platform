import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CasePeriodsController } from './case-periods.controller';
import { CasePeriodsService } from './case-periods.service';
import { FindingCasesController } from './finding-cases.controller';
import { FindingCasesService } from './finding-cases.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [FindingCasesController, CasePeriodsController],
  providers: [FindingCasesService, CasePeriodsService],
})
export class FindingCasesModule {}
