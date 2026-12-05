import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { DraftsService } from '../drafts/drafts.service';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SupportController } from './support.controller';
import { SupportCreateService } from './support.create.service';
import { SupportReadService } from './support.read.service';
import { SupportReplyController } from './support.reply.controller';
import { SupportReplyService } from './support.reply.service';
import { SupportStatusController } from './support.status.controller';
import { SupportStatusService } from './support.status.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
    controllers: [SupportController, SupportReplyController, SupportStatusController],
  providers: [
    SupportReadService,
    SupportCreateService,
    SupportReplyService,
    SupportStatusService,
    // FEAT-COM-08 D8: the create discards the form's draft in its own transaction.
    DraftsService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class SupportModule {}
