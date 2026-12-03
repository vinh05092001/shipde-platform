import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { WaybillLinkController } from './waybill-link.controller';
import { WaybillLinkService } from './waybill-link.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [WaybillLinkController],
  providers: [WaybillLinkService],
})
export class WaybillLinkModule {}
