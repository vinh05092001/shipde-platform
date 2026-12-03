import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_UPDATE_GATEWAY, UnconfirmedCarrierUpdateGateway } from './carrier-update-gateway';
import { ShipmentUpdateController } from './shipment-update.controller';
import { ShipmentUpdateService } from './shipment-update.service';

/** FEAT-SHP-05. No carrier update adapter is confirmed yet, so the gateway refuses every carrier (D6). */
@Module({
  imports: [RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentUpdateController],
  providers: [
    PrismaService,
    ShipmentUpdateService,
    { provide: CARRIER_UPDATE_GATEWAY, useClass: UnconfirmedCarrierUpdateGateway },
  ],
})
export class ShipmentUpdateModule {}
