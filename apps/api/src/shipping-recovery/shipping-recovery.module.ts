import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShippingRecoveryController } from './shipping-recovery.controller';
import { ShippingRecoveryService } from './shipping-recovery.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ShippingRecoveryController],
  providers: [ShippingRecoveryService],
})
export class ShippingRecoveryModule {}
