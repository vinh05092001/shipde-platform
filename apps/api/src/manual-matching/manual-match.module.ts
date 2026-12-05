import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ManualMatchController } from './manual-match.controller';
import { ManualMatchService } from './manual-match.service';
import { ManualQueueController } from './manual-queue.controller';
import { ManualQueueService } from './manual-queue.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ManualMatchController, ManualQueueController],
  providers: [ManualMatchService, ManualQueueService],
})
export class ManualMatchModule {}
