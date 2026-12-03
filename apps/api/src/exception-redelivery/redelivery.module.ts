import { Module } from '@nestjs/common';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RedeliveryController } from './redelivery.controller';
import { RedeliveryService } from './redelivery.service';

/** FEAT-EXC-04 confirmed redelivery requests of delivery exceptions. */
@Module({
  imports: [RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [RedeliveryController],
  providers: [PrismaService, RedeliveryService],
})
export class RedeliveryModule {}
