import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShipmentDraftHistoryService } from './shipment-draft-history.service';
import { ShipmentDraftLifecycleService } from './shipment-draft-lifecycle.service';
import { ShipmentDraftsController } from './shipment-drafts.controller';
import { ShipmentDraftsService } from './shipment-drafts.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ShipmentDraftsController],
  providers: [
    PrismaService,
    ShipmentDraftsService,
    ShipmentDraftHistoryService,
    ShipmentDraftLifecycleService,
  ],
})
export class ShipmentDraftsModule {}
