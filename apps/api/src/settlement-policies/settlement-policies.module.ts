import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SettlementPoliciesController } from './settlement-policies.controller';
import { SettlementPoliciesService } from './settlement-policies.service';
import { SettlementPolicyReviewService } from './settlement-policy-review.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SettlementPoliciesController],
  providers: [PrismaService, SettlementPoliciesService, SettlementPolicyReviewService],
})
export class SettlementPoliciesModule {}
