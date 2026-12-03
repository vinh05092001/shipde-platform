import { Module } from '@nestjs/common';
import { BranchesController } from './branches.controller';
import { BranchesService } from './branches.service';
import { BranchActivityService } from './activity/activity.service';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [BranchesController],
  providers: [BranchesService, BranchActivityService],
  exports: [BranchesService],
})
export class BranchesModule {}
