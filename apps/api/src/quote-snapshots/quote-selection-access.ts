import { draftQuoteInput, type DraftRef } from './draft-quote-input';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { isUuid } from '../orders/order-input';
import {
  ORDER_CREATE,
  ORDER_VIEW,
  type OrderOrigin,
  type OrderScopes,
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
} from '../orders/order-scope';
import { PII_UNMASK } from '../orders/order-view';
import { PrismaService } from '../prisma/prisma.service';
import type { QuoteAccount } from '../quotes/carrier-quote-client';
import { QUOTE_PERMISSION } from '../quotes/live-quotes.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';

/** D11: "Quote/select carrier" A needs both; CS, Finance and the Accountant only view. */
export const SELECT_PERMISSIONS = [QUOTE_PERMISSION, ORDER_CREATE] as const;

function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Không có quyền chọn giá vận chuyển');
}

/** Foreign, missing and out-of-scope rows are refused alike, naming the field only. */
export function notFound(field: string): never {
  throw new CanonicalApiException(
    404,
    'RESOURCE_NOT_FOUND',
    'Không tìm thấy dữ liệu',
    false,
    undefined,
    [{ field, code: 'NOT_FOUND', message: 'Không tìm thấy' }]
  );
}

/**
 * D11 write rule: the unscoped (all branches, all warehouses) choose on any order; everyone else
 * needs the order's branch and warehouse granted. Tenant-wide search never widens this write.
 */
export function selectionInScope(scopes: OrderScopes, origin: OrderOrigin): boolean {
  if (scopes.branches.all && scopes.warehouses.all) return true;
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}

export interface SelectionGrant {
  account: QuoteAccount;
  draft?: Awaited<ReturnType<typeof draftQuoteInput>>;
  pii: boolean;
}

/** Permission and scope for the selection and read routes, from one authorization snapshot. */
@Injectable()
export class QuoteSelectionAccess {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  private async authorize(tx: Prisma.TransactionClient, actor: ActorContext, needs: string[]) {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || needs.some((p) => !permSet.has(p))) forbidden();
    return { actor: actorSnapshot, permissions: permSet };
  }

  /** D11: the order and the ACTIVE connected account, both inside the actor's live grants. */
  selection(
    actor: ActorContext,
    orderId: string,
    accountId: string,
    ref?: DraftRef
  ): Promise<SelectionGrant> {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx) => {
      const auth = await this.authorize(tx, actor, [...SELECT_PERMISSIONS]);
      const order =
        isUuid(orderId) &&
        (await tx.order.findFirst({
          where: { id: orderId.toLowerCase(), merchant_id },
          select: { branch_id: true, warehouse_id: true },
        }));
      if (!order) notFound('id');
      const scopes = await orderScopes(tx, auth.actor, auth.permissions);
      if (!selectionInScope(scopes, await orderOrigin(tx, merchant_id, order))) notFound('id');
      const user = await tx.user.findFirst({
        where: { id: auth.actor.userId, merchant_id },
        select: { store_scopes: true, warehouse_scopes: true, carrier_account_scopes: true },
      });
      if (!user) forbidden();
      const owner = auth.actor.role === 'OWNER' && !auth.actor.customRoleId;
      const account = await tx.carrierAccount.findFirst({
        where: {
          AND: [
            {
              id: accountId,
              merchant_id,
              // The QTE-01 D2 rule: only connected ACTIVE accounts.
              status: { equals: 'ACTIVE', mode: 'insensitive' },
              environment: { not: null },
            },
            accountScope({ owner, ...user }),
          ],
        },
        select: { id: true, merchant_id: true, carrier_code: true, environment: true },
      });
      if (!account) notFound('carrier_account_id');
      const draft =
        ref && (await draftQuoteInput(tx, merchant_id, orderId, ref, account.carrier_code));
      if (draft && draft.status !== 'DRAFT')
        throw new CanonicalApiException(
          409,
          'VERSION_CONFLICT',
          'Bản nháp đã thay đổi. Hãy tải lại bản nháp.'
        );
      return { account, draft, pii: auth.permissions.has(PII_UNMASK) };
    });
  }

  /** D14: null for a foreign, missing, malformed or out-of-scope snapshot; else the PII decision. */
  read(actor: ActorContext, snapshotId: string): Promise<{ pii: boolean } | null> {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx) => {
      const auth = await this.authorize(tx, actor, [ORDER_VIEW]);
      const row =
        isUuid(snapshotId) &&
        (await tx.quoteSnapshot.findFirst({
          where: { id: snapshotId.toLowerCase(), merchant_id },
          select: { order: { select: { branch_id: true, warehouse_id: true } } },
        }));
      if (!row) return null;
      const scopes = await orderScopes(tx, auth.actor, auth.permissions);
      if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, row.order))) return null;
      return { pii: auth.permissions.has(PII_UNMASK) };
    });
  }
}
