import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RateVersionReviewService } from './rate-version-review.service';
import { RateVersionsController } from './rate-versions.controller';
import { RateVersionsService } from './rate-versions.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [RateVersionsController],
  providers: [PrismaService, RateVersionsService, RateVersionReviewService],
})
export class RateVersionsModule {}
