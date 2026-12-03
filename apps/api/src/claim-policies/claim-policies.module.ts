import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ClaimPoliciesController } from './claim-policies.controller';
import { ClaimPoliciesService } from './claim-policies.service';
import { ClaimPolicyReviewService } from './claim-policy-review.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ClaimPoliciesController],
  providers: [PrismaService, ClaimPoliciesService, ClaimPolicyReviewService],
})
export class ClaimPoliciesModule {}
