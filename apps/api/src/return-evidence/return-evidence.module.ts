import { Module } from '@nestjs/common';
import { AttachmentsModule } from '../attachments/attachments.module';
import { validateConfig, type AppConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnEvidenceController } from './return-evidence.controller';
import { ReturnEvidenceService } from './return-evidence.service';

@Module({
  imports: [SessionModule, RbacModule, AttachmentsModule],
  controllers: [ReturnEvidenceController],
  providers: [
    { provide: APP_CONFIG, useFactory: (): AppConfig => validateConfig() },
    PrismaService,
    ReturnEvidenceService,
  ],
})
export class ReturnEvidenceModule {}
