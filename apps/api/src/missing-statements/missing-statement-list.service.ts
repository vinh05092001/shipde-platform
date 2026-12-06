import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { MissingStatementItem } from '@shipde/contracts';
import { canReadAuditDashboard } from '../audit-dashboard/audit-dashboard.service';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActor, shipmentScope, shipmentScopeRefs } from '../cod-ledger/cod-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError, RbacService } from '../rbac/rbac.service';
import { loadApprovedSettlementPolicies } from '../settlement-policies/effective-settlement-policy.repository';
import { isUuid, type ListInput } from '../settlement-policies/settlement-policy-input';
import { missingStatementHistoryPage } from './missing-statement-history';
import { classifyMissingPage } from './missing-statement-list';
import { readMissingPage } from './missing-statement-list.repository';
import { readFrozenRemittances } from './missing-statement-remittance';

export interface MissingStatementPage {
  items: MissingStatementItem[];
  has_more: boolean;
}

type Tx = Prisma.TransactionClient;

const forbidden = (): never => {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem vận đơn thiếu bảng kê');
};

/**
 * D11: carrier accounts of the session shop inside the actor's FEAT-CAR-02 grants, narrowed to the
 * requested one. A foreign or out-of-grant filter yields no account, so the page is empty.
 */
async function grantedAccounts(tx: Tx, actor: ActorContext, filter: string | undefined) {
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: {
      role: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
    },
  });
  if (!user) forbidden();
  const { role, custom_role_id, ...scopes } = user!;
  const accounts = await tx.carrierAccount.findMany({
    where: {
      AND: [
        { merchant_id: actor.merchantId },
        accountScope({ owner: role === 'OWNER' && !custom_role_id, ...scopes }),
        ...(filter === undefined ? [] : [{ id: filter }]),
      ],
    },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  return accounts.map((a) => a.id);
}

/** FEAT-MIS-01 A2: delivered waybills without a statement line, classified on read (D9-D13). */
@Injectable()
export class MissingStatementListService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One RepeatableRead snapshot with ordinary reads: session, user and permission re-check, grants,
   * the page and the policy versions are read together. A serialization failure is a retryable 503.
   */
  list(actor: ActorContext, q: ListInput, now = new Date()): Promise<MissingStatementPage> {
    return this.withAuditSnapshot(actor, (tx, fresh, perms) => this.page(tx, fresh, perms, q, now));
  }

  history(actor: ActorContext, shipmentId: string, beforeSequence?: number) {
    function notFound(): never {
      throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn');
    }

    return this.withAuditSnapshot(actor, async (tx, fresh, perms) => {
      if (!isUuid(shipmentId)) notFound();
      const shipment = await tx.shipment.findFirst({
        where: {
          id: shipmentId.toLowerCase(),
          merchant_id: fresh.merchantId,
          ...(await shipmentScope(tx, fresh, perms)),
        },
        select: { id: true, carrier_account_id: true },
      });
      if (!shipment?.carrier_account_id) return notFound();
      const accountIds = await grantedAccounts(tx, fresh, shipment.carrier_account_id);
      if (!accountIds.length) return notFound();
      const page = await missingStatementHistoryPage(
        tx,
        fresh.merchantId,
        shipment.id,
        beforeSequence
      );
      return { shipment_id: shipment.id, ...page };
    });
  }

  private async withAuditSnapshot<T>(
    actor: ActorContext,
    run: (tx: Tx, fresh: ActorContext, permissions: Set<string>) => Promise<T>
  ): Promise<T> {
    try {
      return await this.db.$transaction(
        async (tx) => {
          const { actor: fresh, permSet } = await readActor(tx, this.rbac, actor);
          if (fresh.role === 'PLATFORM_ADMIN' || !canReadAuditDashboard(permSet)) forbidden();
          return run(tx, fresh, permSet);
        },
        { isolationLevel: 'RepeatableRead' }
      );
    } catch (error) {
      if (!(error instanceof CanonicalApiException) && isDeadlockOrSerializationError(error))
        throw new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'Hệ thống đang bận', true);
      throw error;
    }
  }

  private async page(tx: Tx, fresh: ActorContext, permSet: Set<string>, q: ListInput, now: Date) {
    const accountIds = await grantedAccounts(tx, fresh, q.carrier_account_id);
    if (accountIds.length === 0) return { items: [], has_more: false };
    const rows = await readMissingPage(tx, {
      merchantId: fresh.merchantId,
      accountIds,
      scope: await shipmentScopeRefs(tx, fresh, permSet),
      page: q.page,
      pageSize: q.page_size,
    });
    const page = rows.slice(0, q.page_size);
    const policies = await loadApprovedSettlementPolicies(tx, fresh.merchantId, [
      ...new Set(page.map((r) => r.carrier_account_id)),
    ]);
    const remittances = await readFrozenRemittances(tx, fresh.merchantId, page);
    return {
      items: classifyMissingPage(page, policies, now, remittances),
      has_more: rows.length > q.page_size,
    };
  }
}
