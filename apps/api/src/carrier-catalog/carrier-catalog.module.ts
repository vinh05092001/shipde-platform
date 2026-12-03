import { Module } from '@nestjs/common';
import { CarrierCatalogController } from './carrier-catalog.controller';
import { CarrierCatalogService } from './carrier-catalog.service';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierCatalogController],
  providers: [CarrierCatalogService],
  exports: [CarrierCatalogService],
})
export class CarrierCatalogModule {}
