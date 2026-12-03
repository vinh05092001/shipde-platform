import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_CREATE_GATEWAY, UnconfirmedCarrierGateway } from './carrier-create-gateway';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import { ShipmentCreateController } from './shipment-create.controller';
import { ShipmentCreateService } from './shipment-create.service';

/** FEAT-SHP-02 and FEAT-SHP-03 bulk create. No carrier create adapter is confirmed yet, so the gateway refuses every carrier (D6). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentCreateController],
  providers: [
    ShipmentCreateService,
    ShipmentBulkCreateService,
    { provide: CARRIER_CREATE_GATEWAY, useClass: UnconfirmedCarrierGateway },
  ],
})
export class ShipmentCreateModule {}
