import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierFallbackController } from './carrier-fallback.controller';
import { CarrierFallbackService } from './carrier-fallback.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CarrierFallbackController],
  providers: [PrismaService, CarrierFallbackService],
})
export class CarrierFallbackModule {}
