import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { DraftsService } from '../drafts/drafts.service';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SupportController } from './support.controller';
import { SupportCreateService } from './support.create.service';
import { SupportReadService } from './support.read.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SupportController],
  providers: [
    PrismaService,
    SupportReadService,
    SupportCreateService,
    // FEAT-COM-08 D8: the create discards the form's draft in its own transaction.
    DraftsService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class SupportModule {}
