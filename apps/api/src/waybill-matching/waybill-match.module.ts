import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { WaybillMatchController } from './waybill-match.controller';
import { WaybillMatchService } from './waybill-match.service';
import { WaybillStatusController } from './waybill-status.controller';
import { WaybillStatusService } from './waybill-status.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [WaybillMatchController, WaybillStatusController],
  providers: [WaybillMatchService, WaybillStatusService],
})
export class WaybillMatchModule {}
