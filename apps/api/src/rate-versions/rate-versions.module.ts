import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RateVersionReviewService } from './rate-version-review.service';
import { RateVersionsController } from './rate-versions.controller';
import { RateVersionsService } from './rate-versions.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [RateVersionsController],
  providers: [RateVersionsService, RateVersionReviewService],
})
export class RateVersionsModule {}
