import { Module } from '@nestjs/common';
import { AttachmentsController } from './attachments.controller';
import { ClaimAttachmentsController } from './claim-attachments.controller';
import { FindingAttachmentsController } from './finding-attachments.controller';
import { StatementAttachmentsController } from './statement-attachments.controller';
import { AttachmentsService } from './attachments.service';
import { AttachmentRetention } from './attachment-retention';
import { AttachmentReadService } from './attachment-read.service';
import { AttachmentDeleteService } from './attachment-delete.service';
import { StorageService } from '../storage/storage.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';
import { validateConfig, AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [
    AttachmentsController,
    ClaimAttachmentsController,
    FindingAttachmentsController,
    StatementAttachmentsController,
  ],
  providers: [
    {
      provide: APP_CONFIG,
      useFactory: (): AppConfig => validateConfig(),
    },
    AttachmentsService,
    AttachmentRetention,
    AttachmentReadService,
    AttachmentDeleteService,
    StorageService,
  ],
  exports: [AttachmentsService],
})
export class AttachmentsModule {}
