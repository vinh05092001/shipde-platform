import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentCancelController } from './shipment-cancel.controller';
import { ShipmentCancelService } from './shipment-cancel.service';

@Module({
  imports: [GhnModule, PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentCancelController],
  providers: [ShipmentCancelService],
})
export class ShipmentCancelModule {}
