import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnEvidenceController } from './return-evidence.controller';
import { ReturnEvidenceReadService } from './return-evidence-read.service';
import { ReturnEvidenceService } from './return-evidence.service';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule, AttachmentsModule],
  controllers: [ReturnEvidenceController],
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => validateConfig() },
    ReturnEvidenceService,
    ReturnEvidenceReadService,
  ],
})
export class ReturnEvidenceModule {}
