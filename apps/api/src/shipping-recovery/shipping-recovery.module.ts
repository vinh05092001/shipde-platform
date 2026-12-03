import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ShippingRecoveryController } from './shipping-recovery.controller';
import { ShippingRecoveryService } from './shipping-recovery.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ShippingRecoveryController],
  providers: [PrismaService, ShippingRecoveryService],
})
export class ShippingRecoveryModule {}
