import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierPerformanceController } from './carrier-performance.controller';
import { CarrierPerformanceService } from './carrier-performance.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CarrierPerformanceController],
  exports: [CarrierPerformanceService],
  providers: [CarrierPerformanceService],
})
export class CarrierPerformanceModule {}
