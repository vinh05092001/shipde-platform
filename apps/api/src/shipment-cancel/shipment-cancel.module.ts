import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_CANCEL_GATEWAY, UnconfirmedCancelGateway } from './cancel-gateway';
import { ShipmentCancelController } from './shipment-cancel.controller';
import { ShipmentCancelService } from './shipment-cancel.service';

/** FEAT-SHP-06. No carrier cancel adapter is wired yet, so every cancel takes the safe fallback (D5). */
@Module({
  imports: [RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [ShipmentCancelController],
  providers: [
    PrismaService,
    ShipmentCancelService,
    { provide: CARRIER_CANCEL_GATEWAY, useClass: UnconfirmedCancelGateway },
  ],
})
export class ShipmentCancelModule {}
