import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierCallRecorder } from './carrier-call-recorder';
import { CarrierHealthController } from './carrier-health.controller';
import { CarrierHealthService } from './carrier-health.service';

/** Connector health (FEAT-CAR-07). Import this module to inject CarrierCallRecorder. */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierHealthController],
  providers: [PrismaService, CarrierHealthService, CarrierCallRecorder],
  exports: [CarrierCallRecorder],
})
export class CarrierHealthModule {}
