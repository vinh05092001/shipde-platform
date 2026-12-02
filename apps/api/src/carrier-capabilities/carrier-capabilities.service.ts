import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, loadGrants } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { effectiveCapabilities, type Environment } from './capability-catalog';
import { CapabilityRegistry } from './capability-registry';

type Page = { page: number; page_size: number };

// Connection, pool timeout, transaction and serialization failures: retrying may succeed.
const UNAVAILABLE_CODES = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024', 'P2028', 'P2034']);

/** True for database connectivity failures only; programming errors stay a canonical 500. */
function databaseUnavailable(err: unknown) {
  return (
    err instanceof Prisma.PrismaClientInitializationError ||
    err instanceof Prisma.PrismaClientRustPanicError ||
    (err instanceof Prisma.PrismaClientKnownRequestError && UNAVAILABLE_CODES.has(err.code))
  );
}

/** Effective capabilities of the accounts the caller may list (FEAT-CAR-06 A1). */
@Injectable()
export class CarrierCapabilitiesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry
  ) {}

  async list(actor: ActorContext, page: Page) {
    try {
      // One snapshot: grants, accounts and evidence agree with each other.
      return await this.db.$transaction((tx) => this.inScope(tx, actor, page), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      // Anything else reaches the filter, which answers 500 INTERNAL_ERROR without its message.
      if (!databaseUnavailable(err)) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được năng lực của nhà vận chuyển',
        true
      );
    }
  }

  private async inScope(tx: Prisma.TransactionClient, actor: ActorContext, page: Page) {
    const merchant = actor.merchantId as string;
    const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
    // D6: the same audience and row filter as the carrier account list (CAR-02 D2).
    const grants = await loadGrants(tx, actor, permissions);
    const accounts = await tx.carrierAccount.findMany({
      where: { AND: [{ merchant_id: merchant, environment: { not: null } }, accountScope(grants)] },
      select: { id: true, carrier_code: true, label: true, environment: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      skip: (page.page - 1) * page.page_size,
      take: page.page_size,
    });
    const rows = await this.registry.evidenceFor(
      tx,
      merchant,
      accounts.map((a) => a.id)
    );
    return accounts.map((a) => ({
      carrier_account_id: a.id,
      carrier_code: a.carrier_code,
      alias: a.label,
      // Non-null by the query; the database check limits it to sandbox/production.
      environment: a.environment as Environment,
      capabilities: effectiveCapabilities(
        a.carrier_code,
        a.environment as Environment,
        rows.filter((r) => r.account_id === a.id)
      ),
    }));
  }
}
