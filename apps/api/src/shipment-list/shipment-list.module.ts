import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentListController } from './shipment-list.controller';
import { ShipmentListService } from './shipment-list.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ShipmentListController],
  providers: [ShipmentListService],
})
export class ShipmentListModule {}
