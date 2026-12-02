import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAddressMappingController } from './carrier-address-mapping.controller';
import { CarrierAddressMappingService } from './carrier-address-mapping.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierAddressMappingController],
  providers: [CarrierAddressMappingService, PrismaService],
  exports: [CarrierAddressMappingService],
})
export class CarrierAddressMappingModule {}
