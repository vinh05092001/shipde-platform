import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnConditionsController } from './return-conditions.controller';
import { ReturnConditionsService } from './return-conditions.service';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ReturnScansController, ReturnConditionsController],
  providers: [PrismaService, ReturnScansService, ReturnConditionsService],
})
export class ReturnScansModule {}
