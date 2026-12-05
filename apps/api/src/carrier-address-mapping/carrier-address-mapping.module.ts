import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_ADDRESS_READER, defaultCarrierAddressReader } from './carrier-address-gate';
import { CarrierAddressMappingController } from './carrier-address-mapping.controller';
import { CarrierAddressMappingService } from './carrier-address-mapping.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierAddressMappingController],
  providers: [
    CarrierAddressMappingService,
    // D10: quotes and shipment create resolve through this reader before any carrier call.
    { provide: CARRIER_ADDRESS_READER, useValue: defaultCarrierAddressReader },
  ],
  exports: [CarrierAddressMappingService, CARRIER_ADDRESS_READER],
})
export class CarrierAddressMappingModule {}
