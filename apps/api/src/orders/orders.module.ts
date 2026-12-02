import { Module } from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { OrderBodyErrorFilter } from './order-error.filter';
import { OrdersController } from './orders.controller';
import { OrdersCreateService } from './orders.create.service';
import { OrdersListService } from './orders.list.service';
import { OrdersIngestService } from './orders.ingest.service';
import { OrdersReadService } from './orders.read.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [OrdersController],
  providers: [
    PrismaService,
    OrdersReadService,
    OrdersCreateService,
    OrdersListService,
    OrdersIngestService,
    {
      provide: APP_FILTER,
      useFactory: (host: HttpAdapterHost) => new OrderBodyErrorFilter(host),
      inject: [HttpAdapterHost],
    },
  ],
})
export class OrdersModule {}
