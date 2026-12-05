import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { PickupRequestsController } from './pickup-requests.controller';
import { PickupHandoverService } from './pickup-handover.service';
import { PickupLifecycleService } from './pickup-lifecycle.service';
import { PickupRequestsService } from './pickup-requests.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [PickupRequestsController],
  providers: [PickupRequestsService, PickupHandoverService, PickupLifecycleService],
})
export class PickupRequestsModule {}
