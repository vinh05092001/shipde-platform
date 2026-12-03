import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { RawImportDownloadService } from './raw-import-download.service';
import { RawImportsController } from './raw-imports.controller';
import { RawImportsService } from './raw-imports.service';

@Module({
  imports: [SessionModule, RbacModule],
  controllers: [RawImportsController],
  providers: [
    RawImportsService,
    RawImportDownloadService,
    PrismaService,
    StorageService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class RawImportsModule {}
