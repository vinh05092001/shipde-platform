import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ManualMatchController } from './manual-match.controller';
import { ManualMatchService } from './manual-match.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ManualMatchController],
  providers: [ManualMatchService],
})
export class ManualMatchModule {}
