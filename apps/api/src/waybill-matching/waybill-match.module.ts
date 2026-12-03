import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { WaybillMatchController } from './waybill-match.controller';
import { WaybillMatchService } from './waybill-match.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [WaybillMatchController],
  providers: [WaybillMatchService],
})
export class WaybillMatchModule {}
