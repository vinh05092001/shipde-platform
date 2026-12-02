import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { DraftsPurge } from './drafts-purge';
import { DraftsController } from './drafts.controller';
import { DraftsService } from './drafts.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [DraftsController],
  providers: [
    PrismaService,
    DraftsService,
    DraftsPurge,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class DraftsModule {}
