import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { DetectionController } from './detection.controller';
import { DetectionService } from './detection.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [DetectionController],
  providers: [PrismaService, DetectionService],
})
export class DetectionModule {}
