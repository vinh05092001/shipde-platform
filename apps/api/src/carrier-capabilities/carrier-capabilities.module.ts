import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CapabilityRegistry } from './capability-registry';
import { CarrierCapabilitiesController } from './carrier-capabilities.controller';
import { CarrierCapabilitiesService } from './carrier-capabilities.service';

/** Capability registry (FEAT-CAR-06). Import this module to inject CapabilityRegistry. */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierCapabilitiesController],
  providers: [CarrierCapabilitiesService, CapabilityRegistry],
  exports: [CapabilityRegistry],
})
export class CarrierCapabilitiesModule {}
