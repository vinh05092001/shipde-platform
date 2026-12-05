import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { ServiceabilityModule } from '../serviceability/serviceability.module';
import { SessionModule } from '../session/session.module';
import { ShippingRecoveryController } from './shipping-recovery.controller';
import { ShippingRecoveryService } from './shipping-recovery.service';

@Module({
  // D10.2: the FEAT-AVL-01 rules and carrier probe, bound once in ServiceabilityModule.
  imports: [PrismaModule, RbacModule, SessionModule, ServiceabilityModule],
  controllers: [ShippingRecoveryController],
  providers: [ShippingRecoveryService],
})
export class ShippingRecoveryModule {}
