import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_UPDATE_GATEWAY, UnconfirmedCarrierUpdateGateway } from './carrier-update-gateway';
import { ShipmentUpdateController } from './shipment-update.controller';
import { ShipmentUpdateReconciler } from './shipment-update-reconciler';
import { ShipmentUpdateService } from './shipment-update.service';

/** FEAT-SHP-05 (A2: background reconciler). No carrier update adapter is confirmed yet, so the gateway refuses every carrier (D6). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentUpdateController],
  providers: [
    ShipmentUpdateService,
    ShipmentUpdateReconciler,
    { provide: CARRIER_UPDATE_GATEWAY, useClass: UnconfirmedCarrierUpdateGateway },
  ],
})
export class ShipmentUpdateModule {}
