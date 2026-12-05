import { Module } from '@nestjs/common';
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
  providers: [SupportReadService, SupportCreateService, SupportReplyService, SupportStatusService],
})
export class SupportModule {}
