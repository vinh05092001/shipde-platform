import { Inject, Injectable } from '@nestjs/common';
import type { CarrierAccountCircuits } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, loadGrants } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { CarrierIsolationService } from './carrier-isolation.service';
import type { CircuitSnapshot, CircuitState } from './isolation-policy';

const SEVERITY: Record<CircuitState, number> = { CLOSED: 0, HALF_OPEN: 1, OPEN: 2 };

function worst(circuits: CircuitSnapshot[]): CircuitState {
  return circuits.reduce<CircuitState>(
    (acc, c) => (SEVERITY[c.state] > SEVERITY[acc] ? c.state : acc),
    'CLOSED'
  );
}

/** D5: the same audience, grants and rows as the carrier account list (FEAT-CAR-02 D2). */
@Injectable()
export class CircuitReadService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CarrierIsolationService) private readonly isolation: CarrierIsolationService
  ) {}

  async list(
    actor: ActorContext,
    page: { page: number; page_size: number }
  ): Promise<CarrierAccountCircuits[]> {
    let rows: { id: string; carrier_code: string }[];
    try {
      rows = await this.db.$transaction(
        async (tx) => {
          const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
          const grants = await loadGrants(tx, actor, permissions);
          return tx.carrierAccount.findMany({
            where: {
              AND: [
                { merchant_id: actor.merchantId, environment: { not: null } },
                accountScope(grants),
              ],
            },
            select: { id: true, carrier_code: true },
            orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
            skip: (page.page - 1) * page.page_size,
            take: page.page_size,
          });
        },
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Chưa tải được trạng thái', true);
    }
    const circuits = this.isolation.snapshot(
      actor.merchantId,
      rows.map((r) => r.id)
    );
    return rows.map((r) => {
      const own = circuits.filter((c) => c.accountId === r.id.toLowerCase());
      return {
        carrier_account_id: r.id,
        carrier_code: r.carrier_code,
        state: worst(own),
        circuits: own.map((c) => ({
          capability: c.capability,
          state: c.state,
          consecutive_failures: c.consecutiveFailures,
          in_flight: c.inFlight,
          retry_after_seconds: c.retryAfterMs === null ? null : Math.ceil(c.retryAfterMs / 1000),
        })),
      };
    });
  }
}
