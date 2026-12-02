import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { OrdersController } from './orders.controller';
import { OrdersCreateService } from './orders.create.service';
import { OrdersReadService } from './orders.read.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [OrdersController],
  providers: [PrismaService, OrdersReadService, OrdersCreateService],
})
export class OrdersModule {}
