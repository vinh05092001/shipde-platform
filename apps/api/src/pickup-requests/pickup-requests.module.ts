import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { PickupRequestsController } from './pickup-requests.controller';
import { PickupRequestsService } from './pickup-requests.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [PickupRequestsController],
  providers: [PrismaService, PickupRequestsService],
})
export class PickupRequestsModule {}
