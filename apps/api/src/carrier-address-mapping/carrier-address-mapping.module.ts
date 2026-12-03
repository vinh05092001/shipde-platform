import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierAddressMappingController } from './carrier-address-mapping.controller';
import { CarrierAddressMappingService } from './carrier-address-mapping.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierAddressMappingController],
  providers: [CarrierAddressMappingService],
  exports: [CarrierAddressMappingService],
})
export class CarrierAddressMappingModule {}
