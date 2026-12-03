import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import {
  CARRIER_CREATE_GATEWAY,
  UnconfirmedCarrierGateway,
} from '../shipment-create/carrier-create-gateway';
import { CarrierSwitchController } from './carrier-switch.controller';
import { CarrierSwitchService } from './carrier-switch.service';

/**
 * FEAT-SHP-07. The create gateway binding is the FEAT-SHP-02 one (D6 there): no carrier create
 * adapter is confirmed yet, so every target account is CARRIER_UNSUPPORTED until one is wired.
 */
@Module({
  imports: [RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [CarrierSwitchController],
  providers: [
    PrismaService,
    CarrierSwitchService,
    { provide: CARRIER_CREATE_GATEWAY, useClass: UnconfirmedCarrierGateway },
  ],
})
export class CarrierSwitchModule {}
