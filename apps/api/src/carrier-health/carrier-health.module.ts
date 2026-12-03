import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierCallRecorder } from './carrier-call-recorder';
import { CarrierHealthMaintenance } from './carrier-health-maintenance';
import { CarrierHealthController } from './carrier-health.controller';
import { CarrierHealthService } from './carrier-health.service';

/**
 * Connector health (FEAT-CAR-07): the read, the recorder producers inject, and the outage and
 * retention maintenance.
 */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierHealthController],
  providers: [CarrierHealthService, CarrierCallRecorder, CarrierHealthMaintenance],
  exports: [CarrierCallRecorder],
})
export class CarrierHealthModule {}
