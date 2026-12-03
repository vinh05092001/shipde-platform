import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [LabelController],
  providers: [LabelService],
})
export class LabelsModule {}
