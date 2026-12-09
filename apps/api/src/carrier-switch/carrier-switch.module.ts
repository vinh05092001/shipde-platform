import { Module } from '@nestjs/common';
import { GhnModule } from '../ghn/ghn.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CarrierSwitchController } from './carrier-switch.controller';
import { CarrierSwitchService } from './carrier-switch.service';

@Module({
  imports: [GhnModule, PrismaModule, RbacModule, SessionModule, CarrierCapabilitiesModule],
  controllers: [CarrierSwitchController],
  providers: [CarrierSwitchService],
})
export class CarrierSwitchModule {}
