import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SessionModule } from '../session/session.module';
import { AdminCatalogController } from './admin-catalog.controller';
import { AdminCatalogService } from './admin-catalog.service';

/** Ship Dễ platform reference/config management (FEAT-ADM-01). */
@Module({
  imports: [SessionModule],
  controllers: [AdminCatalogController],
  providers: [PrismaService, AdminCatalogService],
})
export class AdminCatalogModule {}
