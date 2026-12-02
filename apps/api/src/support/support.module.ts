import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SupportController } from './support.controller';
import { SupportCreateService } from './support.create.service';
import { SupportReadService } from './support.read.service';
import { SupportReplyController } from './support.reply.controller';
import { SupportReplyService } from './support.reply.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SupportController, SupportReplyController],
  providers: [PrismaService, SupportReadService, SupportCreateService, SupportReplyService],
})
export class SupportModule {}
