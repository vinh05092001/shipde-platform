import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierHealth } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope, loadGrants } from '../carrier-accounts/carrier-account-scope';
import { PrismaService } from '../prisma/prisma.service';
import { RbacService } from '../rbac/rbac.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { callStats, dbNow } from './call-stats';
import { NO_CALLS, evaluate } from './health-policy';

type Page = { page: number; page_size: number };

/** Read-only connector health for the accounts the caller may list (FEAT-CAR-07 A1). */
@Injectable()
export class CarrierHealthService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async list(actor: ActorContext, page: Page) {
    try {
      // One snapshot: grants, accounts, events and the evaluation clock agree with each other.
      return await this.db.$transaction((tx) => this.inScope(tx, actor, page), {
        isolationLevel: 'RepeatableRead',
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được tình trạng kết nối',
        true
      );
    }
  }

  private async inScope(tx: Prisma.TransactionClient, actor: ActorContext, page: Page) {
    const permissions = new Set(await this.rbac.getActorPermissions(actor, tx));
    // D4: the same audience and row filter as the carrier account list (CAR-02 D2).
    const grants = await loadGrants(tx, actor, permissions);
    const accounts = await tx.carrierAccount.findMany({
      where: {
        AND: [{ merchant_id: actor.merchantId, environment: { not: null } }, accountScope(grants)],
      },
      select: { id: true, carrier_code: true, label: true, environment: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      skip: (page.page - 1) * page.page_size,
      take: page.page_size,
    });
    const now = await dbNow(tx);
    const ids = accounts.map((a) => a.id);
    const byAccount = await callStats(tx, actor.merchantId as string, ids, now);
    const items = accounts.map(
      (a): CarrierHealth => ({
        carrier_account_id: a.id,
        carrier_code: a.carrier_code,
        alias: a.label,
        // Non-null by the query; the database check constraint limits it to sandbox/production.
        environment: a.environment as CarrierHealth['environment'],
        ...evaluate(byAccount.get(a.id) ?? NO_CALLS, now),
      })
    );
    return { items, evaluated_at: now.toISOString() };
  }
}
