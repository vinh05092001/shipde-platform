import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierIsolationController } from './carrier-isolation.controller';
import { CarrierIsolationService } from './carrier-isolation.service';
import { CircuitReadService } from './circuit-read.service';

/** Import this module to share the single per-process CarrierIsolationService instance. */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierIsolationController],
  providers: [CarrierIsolationService, CircuitReadService],
  exports: [CarrierIsolationService],
})
export class CarrierIsolationModule {}
