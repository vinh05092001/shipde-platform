import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CasePeriodsController } from './case-periods.controller';
import { CasePeriodsService } from './case-periods.service';
import { CaseRecoveriesController } from './case-recoveries.controller';
import { CaseRecoveriesService } from './case-recoveries.service';
import { FindingCasesController } from './finding-cases.controller';
import { FindingCasesService } from './finding-cases.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [FindingCasesController, CasePeriodsController, CaseRecoveriesController],
  providers: [FindingCasesService, CasePeriodsService, CaseRecoveriesService],
})
export class FindingCasesModule {}
