import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { AdminCatalogController } from './admin-catalog.controller';
import { AdminCatalogService } from './admin-catalog.service';
import { CatalogDraftService } from './catalog-draft.service';
import { CatalogPublishService } from './catalog-publish.service';

/** Ship Dễ platform reference/config management (FEAT-ADM-01). */
@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [AdminCatalogController],
  providers: [AdminCatalogService, CatalogDraftService, CatalogPublishService],
})
export class AdminCatalogModule {}
