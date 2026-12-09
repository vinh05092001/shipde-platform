import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AddressReferenceStore } from '../addresses/reference-store';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { GlobalExceptionFilter } from '../errors/global-exception.filter';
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
    // The JSON body parser runs before routing, so its error never reaches the controller filter.
    // The app-wide filter gives /orders its envelope and every other path the canonical one. The same
    // class is registered by AppModule; both instances behave identically whichever Nest selects.
    { provide: APP_FILTER, useClass: GlobalExceptionFilter },
  ],
})
export class OrdersModule {}
