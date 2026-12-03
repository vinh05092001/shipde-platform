import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ManualMatchController } from './manual-match.controller';
import { ManualMatchService } from './manual-match.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ManualMatchController],
  providers: [PrismaService, ManualMatchService],
})
export class ManualMatchModule {}
