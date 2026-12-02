import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SavedViewsController } from './saved-views.controller';
import { SavedViewsService } from './saved-views.service';

/** FEAT-COM-02 A2: saved list views. */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SavedViewsController],
  providers: [PrismaService, SavedViewsService],
})
export class SavedViewsModule {}
