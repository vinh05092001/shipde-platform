import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { LabelPrintController } from './label-print.controller';
import { LabelPrintService } from './label-print.service';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [LabelController, LabelPrintController],
  providers: [LabelService, LabelPrintService],
})
export class LabelsModule {}
