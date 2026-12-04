import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnConditionCorrectionsService } from './return-condition-corrections.service';
import { ReturnConditionsController } from './return-conditions.controller';
import { ReturnConditionsService } from './return-conditions.service';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ReturnScansController, ReturnConditionsController],
  providers: [ReturnScansService, ReturnConditionsService, ReturnConditionCorrectionsService],
})
export class ReturnScansModule {}
