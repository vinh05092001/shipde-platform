import { Module } from '@nestjs/common';
import { ImportsController } from './imports.controller';
import { ImportsService } from './imports.service';
import { PrismaModule } from '../prisma/prisma.module';
import { StorageService } from '../storage/storage.service';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';
import { APP_CONFIG } from '../config.token';
import { validateConfig } from '@shipde/config';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [ImportsController],
  providers: [
    ImportsService,
    StorageService,
    {
      provide: APP_CONFIG,
      useFactory: () => validateConfig(),
    },
  ],
  exports: [ImportsService],
})
export class ImportsModule {}
