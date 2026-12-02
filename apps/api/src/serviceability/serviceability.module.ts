import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ELIGIBILITY_RULES, SEED_ELIGIBILITY_RULES } from './eligibility-rules';
import { SERVICEABILITY_PROBE, UnconnectedProbe } from './serviceability-probe';
import { ServiceabilityController } from './serviceability.controller';
import { ServiceabilityService } from './serviceability.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ServiceabilityController],
  providers: [
    PrismaService,
    ServiceabilityService,
    { provide: ELIGIBILITY_RULES, useValue: SEED_ELIGIBILITY_RULES },
    { provide: SERVICEABILITY_PROBE, useClass: UnconnectedProbe },
  ],
})
export class ServiceabilityModule {}
