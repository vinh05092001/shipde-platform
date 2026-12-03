import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { DetectionController } from './detection.controller';
import { DetectionService } from './detection.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [DetectionController],
  providers: [DetectionService],
})
export class DetectionModule {}
