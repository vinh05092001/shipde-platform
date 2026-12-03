import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { WaybillMatchController } from './waybill-match.controller';
import { WaybillMatchService } from './waybill-match.service';
import { WaybillStatusController } from './waybill-status.controller';
import { WaybillStatusService } from './waybill-status.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [WaybillMatchController, WaybillStatusController],
  providers: [PrismaService, WaybillMatchService, WaybillStatusService],
})
export class WaybillMatchModule {}
