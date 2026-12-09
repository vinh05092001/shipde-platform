import { Injectable, Inject, Optional } from '@nestjs/common';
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

    // Prior P1 #19: informational only. A missing email/SMS provider must not withdraw the API from
    // the edge; verification flows answer 503 VERIFICATION_UNAVAILABLE instead.
    checks.verification_delivery =
      (this.verification as { available?: boolean } | undefined)?.available === false
        ? 'down'
        : 'up';

    const isReady = database === 'up' && redis === 'up' && storage === 'up' && isRbacReady;
    return { isReady, checks };
  }
}
