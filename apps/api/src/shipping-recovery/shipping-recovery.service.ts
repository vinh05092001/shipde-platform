import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ShipmentRecoveryPlan } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { accountScope } from '../carrier-accounts/carrier-account-scope';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { MATRIX_EVIDENCE_DATE } from '../carrier-fallback/fallback-plan';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  notFound,
  orderAccess,
  SHIPMENT_DRAFT_PERMISSION,
} from '../shipment-drafts/shipment-draft-access';
import { accountOutcome, inputIssues, recoveryActions } from './recovery-plan';

type Tx = Prisma.TransactionClient;
/** D6: a shop has a handful of carrier accounts; the bound keeps one read finite. */
export const RECOVERY_ACCOUNT_LIMIT = 100;

function forbidden(): never {
  throw new CanonicalApiException(
    403,
    'FORBIDDEN_PERMISSION_REQUIRED',
    'Bạn không có quyền tạo hoặc sửa vận đơn'
  );
}

/**
 * D2: read-only, so the session, user, role and permissions are ordinary reads in the caller's
 * RepeatableRead snapshot (no FOR UPDATE). Returns the actor with its live role, the live
 * permission set and the user's grants, all from that snapshot.
 */
async function readRecoveryActor(tx: Tx, rbac: RbacService, actor: ActorContext) {
  const permissions = await readActorPermissions(tx, rbac, actor);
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
  if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(SHIPMENT_DRAFT_PERMISSION))
    forbidden();
  const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  return { live, permissions, user };
}

/** FEAT-AVL-02 A1: why a shipment draft has no carrier option yet, and what the user can do. */
@Injectable()
export class ShippingRecoveryService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async plan(actor: ActorContext, id: string): Promise<ShipmentRecoveryPlan> {
    const merchant_id = actor.merchantId;
    const plan = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const { live, permissions, user } = await readRecoveryActor(tx, this.rbac, actor);
      const scopes = await orderScopes(tx, live, permissions);
      if (!isUuid(id)) return null;
      const draft = await tx.shipmentDraft.findFirst({
        where: { id: id.toLowerCase(), merchant_id, status: 'DRAFT' },
        select: {
          id: true,
          version: true,
          order: {
            select: {
              branch_id: true,
              warehouse_id: true,
              recipient_province: true,
              recipient_district: true,
              recipient_ward: true,
            },
          },
        },
      });
      if (!draft) return null;
      // Read scope exactly as GET /shipment-drafts/{id}; write scope decides whether to edit.
      const access = await orderAccess(tx, merchant_id, scopes, draft.order);
      if (access === 'none') return null;
      const origin = await orderOrigin(tx, merchant_id, draft.order);
      const issues = inputIssues({ ...draft.order, warehouse_id: origin.warehouse_id });
      const grants = {
        owner: user.role === 'OWNER' && !user.custom_role_id,
        store_scopes: user.store_scopes,
        warehouse_scopes: user.warehouse_scopes,
        carrier_account_scopes: user.carrier_account_scopes,
      };
      // D6: accounts the user may use, bound to no warehouse or to the draft's sender warehouse.
      const rows = await tx.carrierAccount.findMany({
        where: {
          AND: [
            { merchant_id },
            accountScope(grants),
            {
              OR: [
                { warehouse_id: null },
                ...(origin.warehouse_id ? [{ warehouse_id: origin.warehouse_id }] : []),
              ],
            },
          ],
        },
        select: {
          id: true,
          carrier_code: true,
          status: true,
          environment: true,
          permission_profile: true,
        },
        orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
        take: RECOVERY_ACCOUNT_LIMIT,
      });
      const accounts = rows.map(accountOutcome);
      return {
        draft_id: draft.id,
        draft_version: draft.version,
        evidence_date: MATRIX_EVIDENCE_DATE,
        ...recoveryActions(issues, accounts, access === 'write'),
        editable: access === 'write',
        input_issues: issues,
        accounts,
      };
    });
    return plan ?? notFound();
  }
}
