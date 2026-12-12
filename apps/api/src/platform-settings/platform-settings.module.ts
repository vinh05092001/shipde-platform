import { Module } from '@nestjs/common';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { PlatformSettingsController } from './platform-settings.controller';
import { PlatformSettingsProbe } from './platform-settings-probe';
import { PlatformSettingsRuntime } from './platform-settings-runtime';
import { PlatformSettingsService } from './platform-settings.service';

@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [PlatformSettingsController],
  providers: [
    { provide: CarrierVault, useFactory: () => CarrierVault.fromEnvironment() },
    PlatformSettingsRuntime,
    PlatformSettingsProbe,
    PlatformSettingsService,
  ],
  exports: [PlatformSettingsRuntime],
})
export class PlatformSettingsModule {}
