import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentUpdateController } from './shipment-update.controller';
import { ShipmentUpdateReconciler } from './shipment-update-reconciler';
import { ShipmentUpdateService } from './shipment-update.service';

@Module({
  imports: [GhnModule, PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentUpdateController],
  providers: [ShipmentUpdateService, ShipmentUpdateReconciler],
})
export class ShipmentUpdateModule {}
