import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierPerformanceController } from './carrier-performance.controller';
import { CarrierPerformanceService } from './carrier-performance.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierPerformanceController],
  providers: [PrismaService, CarrierPerformanceService],
})
export class CarrierPerformanceModule {}
