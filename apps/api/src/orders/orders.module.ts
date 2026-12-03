import { Module } from '@nestjs/common';
import { APP_FILTER, HttpAdapterHost } from '@nestjs/core';
import { AddressReferenceStore } from '../addresses/reference-store';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { OrderBodyErrorFilter } from './order-error.filter';
import { OrdersController } from './orders.controller';
import { OrdersCreateService } from './orders.create.service';
import { OrdersIngestService } from './orders.ingest.service';
import { OrdersReadService } from './orders.read.service';
import { OrdersValidateService } from './orders.validate.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [OrdersController],
  providers: [
    PrismaService,
    AddressReferenceStore,
    OrdersReadService,
    OrdersCreateService,
    OrdersValidateService,
    OrdersIngestService,
    {
      provide: APP_FILTER,
      useFactory: (host: HttpAdapterHost) => new OrderBodyErrorFilter(host),
      inject: [HttpAdapterHost],
    },
  ],
})
export class OrdersModule {}
