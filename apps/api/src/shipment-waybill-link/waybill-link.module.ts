import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { WaybillLinkController } from './waybill-link.controller';
import { WaybillLinkService } from './waybill-link.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [WaybillLinkController],
  providers: [PrismaService, WaybillLinkService],
})
export class WaybillLinkModule {}
