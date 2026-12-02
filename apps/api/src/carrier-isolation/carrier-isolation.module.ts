import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierIsolationController } from './carrier-isolation.controller';
import { CarrierIsolationService } from './carrier-isolation.service';
import { CircuitReadService } from './circuit-read.service';

/** Import this module to share the single per-process CarrierIsolationService instance. */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierIsolationController],
  providers: [PrismaService, CarrierIsolationService, CircuitReadService],
  exports: [CarrierIsolationService],
})
export class CarrierIsolationModule {}
