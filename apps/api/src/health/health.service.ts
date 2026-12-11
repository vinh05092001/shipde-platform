import { Injectable, Inject, Optional } from '@nestjs/common';
import { isProductionEnvironment } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { StorageService } from '../storage/storage.service';
import { RbacService } from '../rbac/rbac.service';
import type { IVerificationDeliveryAdapter, ReadinessDependencyChecks } from '@shipde/contracts';
import { VERIFICATION_ADAPTER } from '../auth/auth.tokens';

@Injectable()
export class HealthService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RedisService) private readonly redis: RedisService,
    @Inject(StorageService) private readonly storage: StorageService,
    @Optional() @Inject(RbacService) private readonly rbacService?: RbacService,
    @Optional()
    @Inject(VERIFICATION_ADAPTER)
    private readonly verification?: IVerificationDeliveryAdapter
  ) {}

  async checkReadiness(): Promise<{ isReady: boolean; checks: ReadinessDependencyChecks }> {
    const [database, redis, storage] = await Promise.all([
      this.prisma.checkReadiness(),
      this.redis.checkReadiness(),
      this.storage.checkReadiness(),
    ]);

    const checks: ReadinessDependencyChecks = {
      database,
      redis,
      storage,
    };

    let isRbacReady = false;
    if (this.rbacService) {
      if (!this.rbacService.isReady() && (this.rbacService as any).inFlightSeedPromise) {
        try {
          await (this.rbacService as any).inFlightSeedPromise;
        } catch {
          // in-flight seed failed; fail closed
        }
      }
      isRbacReady = this.rbacService.isReady();
      checks.rbac = isRbacReady ? 'up' : 'down';
    } else {
      checks.rbac = 'down';
    }

    // Production requires a provider that explicitly reports configured delivery. Missing bindings
    // and the development stub cannot admit traffic. No provider network call is made by this probe.
    const production = isProductionEnvironment();
    const available = this.verification?.available;
    const verificationReady = production ? available === true : available !== false;
    checks.verification_delivery = verificationReady ? 'up' : 'down';

    const isReady =
      database === 'up' &&
      redis === 'up' &&
      storage === 'up' &&
      isRbacReady &&
      (!production || verificationReady);
    return { isReady, checks };
  }
}
