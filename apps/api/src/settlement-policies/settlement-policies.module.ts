import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementPoliciesController } from './settlement-policies.controller';
import { SettlementPoliciesService } from './settlement-policies.service';
import { SettlementPolicyReviewService } from './settlement-policy-review.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [SettlementPoliciesController],
  providers: [SettlementPoliciesService, SettlementPolicyReviewService],
})
export class SettlementPoliciesModule {}
