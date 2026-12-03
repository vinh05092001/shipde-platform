import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimPoliciesController } from './claim-policies.controller';
import { ClaimPoliciesService } from './claim-policies.service';
import { ClaimPolicyReviewService } from './claim-policy-review.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ClaimPoliciesController],
  providers: [ClaimPoliciesService, ClaimPolicyReviewService],
})
export class ClaimPoliciesModule {}
