import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [LabelController],
  providers: [PrismaService, LabelService],
})
export class LabelsModule {}
