import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentDraftHistoryService } from './shipment-draft-history.service';
import { ShipmentDraftLifecycleService } from './shipment-draft-lifecycle.service';
import { ShipmentDraftsController } from './shipment-drafts.controller';
import { ShipmentDraftsService } from './shipment-drafts.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ShipmentDraftsController],
  providers: [ShipmentDraftsService, ShipmentDraftHistoryService, ShipmentDraftLifecycleService],
})
export class ShipmentDraftsModule {}
