import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentBulkCreateJobService } from './shipment-bulk-create-job.service';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import { ShipmentManualSettleService } from './shipment-create-manual';
import { ShipmentCreateReconciler } from './shipment-create-reconciler';
import { ShipmentCreateController } from './shipment-create.controller';
import { ShipmentCreateService } from './shipment-create.service';

@Module({
  imports: [
    GhnModule,
    PrismaModule,
    RbacModule,
    SessionModule,
    CarrierCapabilitiesModule,
    CarrierAddressMappingModule,
  ],
  controllers: [ShipmentCreateController],
  providers: [
    ShipmentCreateService,
    ShipmentBulkCreateService,
    ShipmentBulkCreateJobService,
    ShipmentManualSettleService,
    ShipmentCreateReconciler,
  ],
})
export class ShipmentCreateModule {}
