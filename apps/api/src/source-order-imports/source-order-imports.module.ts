import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { SourceOrderImportsController } from './source-order-imports.controller';
import { SourceOrderStagingService } from './source-order-staging.service';

/** FEAT-IMP-03 source-order file import (A1: stateless profile; A2: staging with lineage). */
@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SourceOrderImportsController],
  providers: [
    StorageService,
    SourceOrderStagingService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class SourceOrderImportsModule {}
