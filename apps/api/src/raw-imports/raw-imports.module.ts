import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { RawImportDownloadService } from './raw-import-download.service';
import { RawImportLineageService } from './raw-import-lineage.service';
import { RawImportsController } from './raw-imports.controller';
import { RawImportsService } from './raw-imports.service';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [RawImportsController],
  providers: [
    RawImportsService,
    RawImportDownloadService,
    RawImportLineageService,
    StorageService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
  // D17: FEAT-IMP-02 resolves the (source_file_id, revision) its records cite.
  exports: [RawImportLineageService],
})
export class RawImportsModule {}
