import { Module } from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { AddressReferenceStore } from '../addresses/reference-store';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { OrderBodyErrorFilter } from './order-error.filter';
import { OrdersController } from './orders.controller';
import { OrdersCreateService } from './orders.create.service';
import { OrdersEditService } from './orders.edit.service';
import { OrdersListService } from './orders.list.service';
import { OrdersIngestHistoryService } from './orders.ingest-history.service';
import { OrdersIngestService } from './orders.ingest.service';
import { OrdersReadService } from './orders.read.service';
import { OrdersValidateService } from './orders.validate.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [OrdersController],
  providers: [
    AddressReferenceStore,
    OrdersReadService,
    OrdersCreateService,
    OrdersListService,
    OrdersValidateService,
    OrdersIngestService,
    OrdersIngestHistoryService,
    OrdersEditService,
    {
      provide: APP_FILTER,
      useFactory: (host: HttpAdapterHost) => new OrderBodyErrorFilter(host),
      inject: [HttpAdapterHost],
    },
  ],
})
export class OrdersModule {}
