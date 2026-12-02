import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CapabilityRegistry } from './capability-registry';
import { CarrierCapabilitiesController } from './carrier-capabilities.controller';
import { CarrierCapabilitiesService } from './carrier-capabilities.service';

/** Capability registry (FEAT-CAR-06). Import this module to inject CapabilityRegistry. */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierCapabilitiesController],
  providers: [PrismaService, CarrierCapabilitiesService, CapabilityRegistry],
  exports: [CapabilityRegistry],
})
export class CarrierCapabilitiesModule {}
