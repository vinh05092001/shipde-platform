import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RateEffectiveService } from './rate-effective.service';
import { RateTestExamplesService } from './rate-test-examples.service';
import { RateVersionReviewService } from './rate-version-review.service';
import { RateVersionsController } from './rate-versions.controller';
import { RateVersionsService } from './rate-versions.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [RateVersionsController],
  providers: [
    RateVersionsService,
    RateVersionReviewService,
    RateEffectiveService,
    RateTestExamplesService,
  ],
})
export class RateVersionsModule {}
