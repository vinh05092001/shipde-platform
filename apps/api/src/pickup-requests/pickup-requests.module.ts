import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { PickupRequestsController } from './pickup-requests.controller';
import { PickupRequestsService } from './pickup-requests.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [PickupRequestsController],
  providers: [PickupRequestsService],
})
export class PickupRequestsModule {}
