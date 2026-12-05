import { Module } from '@nestjs/common';
import { CarrierAddressMappingModule } from '../carrier-address-mapping/carrier-address-mapping.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_CREATE_GATEWAY, UnconfirmedCarrierGateway } from './carrier-create-gateway';
import { ShipmentBulkCreateJobService } from './shipment-bulk-create-job.service';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import { ShipmentManualSettleService } from './shipment-create-manual';
import { ShipmentCreateReconciler } from './shipment-create-reconciler';
import { ShipmentCreateController } from './shipment-create.controller';
import { ShipmentCreateService } from './shipment-create.service';

/** FEAT-SHP-02 (A2: manual settle and background reconciler) and FEAT-SHP-03 bulk create (A2: background job). No carrier create adapter is confirmed yet, so the gateway refuses every carrier (D6). */
@Module({
  imports: [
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
    { provide: CARRIER_CREATE_GATEWAY, useClass: UnconfirmedCarrierGateway },
  ],
})
export class ShipmentCreateModule {}
