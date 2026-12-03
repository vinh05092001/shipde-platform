import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { LabelPrintController } from './label-print.controller';
import { LabelPrintService } from './label-print.service';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [LabelController, LabelPrintController],
  providers: [PrismaService, LabelService, LabelPrintService],
})
export class LabelsModule {}
