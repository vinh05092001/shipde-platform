import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CARRIER_LABEL_GATEWAY, UnconfirmedLabelGateway } from './label-carrier-gateway';
import { LabelPrintController } from './label-print.controller';
import { LabelPrintService } from './label-print.service';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';

/** FEAT-LBL-01/02. No carrier label adapter is wired yet, so every label is the normalized one (D10). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [LabelController, LabelPrintController],
  providers: [
    LabelService,
    LabelPrintService,
    { provide: CARRIER_LABEL_GATEWAY, useClass: UnconfirmedLabelGateway },
  ],
})
export class LabelsModule {}
