import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SupportAccessController } from './support-access.controller';
import { SupportAccessService } from './support-access.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SupportAccessController],
  providers: [PrismaService, SupportAccessService],
})
export class SupportAccessModule {}
