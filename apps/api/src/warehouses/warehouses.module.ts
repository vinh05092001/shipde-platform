import { Module } from '@nestjs/common';
import { WarehousesController } from './warehouses.controller';
import { WarehousesService } from './warehouses.service';
import { PrismaModule } from '../prisma/prisma.module';
import { AddressReferenceStore } from '../addresses/reference-store';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [WarehousesController],
  providers: [WarehousesService, AddressReferenceStore],
  exports: [WarehousesService],
})
export class WarehousesModule {}
