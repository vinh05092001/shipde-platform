import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ShipmentCarrierSwitchAccount, ShipmentCarrierSwitchPlan } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { readActorPermissions } from '../carrier-address-mapping/read-actor';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  CARRIER_CREATE_GATEWAY,
  type CarrierCreateGateway,
} from '../shipment-create/carrier-create-gateway';
import {
  activeAccount,
  actorGranted,
  createRefusal,
} from '../shipment-create/shipment-create-account';
import { orderAccess, SHIPMENT_DRAFT_PERMISSION } from '../shipment-drafts/shipment-draft-access';
import { currentState, EVENT_ORDER } from '../tracking/tracking-view';
import { accountOutcome, switchDecision, switchStage } from './carrier-switch-plan';

type Tx = Prisma.TransactionClient;
/** D4: a shop has a handful of carrier accounts; the bound keeps one read finite. */
export const SWITCH_ACCOUNT_LIMIT = 100;

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn');
}

function forbidden(): never {
  throw new CanonicalApiException(
    403,
    'FORBIDDEN_PERMISSION_REQUIRED',
    'Bạn không có quyền tạo hoặc sửa vận đơn'
  );
}

/**
 * FEAT-SHP-07 A1: whether a created shipment may still move to another carrier account, and which
 * accounts it may move to. Read-only; the switch command itself is Slice A2.
 */
@Injectable()
export class CarrierSwitchService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: CapabilityRegistry,
    @Inject(CARRIER_CREATE_GATEWAY) private readonly gateway: CarrierCreateGateway
  ) {}

  async plan(actor: ActorContext, id: string): Promise<ShipmentCarrierSwitchPlan> {
    const plan = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    return plan ?? notFound();
  }

  /**
   * D2: one RepeatableRead snapshot of ordinary reads (no FOR UPDATE on a read route): session,
   * user, permissions and grants first, then the shipment, its latest event, its handover record
   * and the accounts.
   */
  private async snapshot(tx: Tx, actor: ActorContext, id: string) {
    const merchant_id = actor.merchantId;
    const permissions = await readActorPermissions(tx, this.rbac, actor);
    const user = await tx.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: { role: true, custom_role_id: true },
    });
    if (!user || user.role === 'PLATFORM_ADMIN' || !permissions.has(SHIPMENT_DRAFT_PERMISSION))
      forbidden();
    const live = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
    const scopes = await orderScopes(tx, live, permissions);
    if (!isUuid(id)) return null;
    const shipment = await tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      select: {
        id: true,
        version: true,
        carrier_code: true,
        carrier_account_id: true,
        current_status: true,
        branch_id: true,
        warehouse_id: true,
      },
    });
    if (!shipment) return null;
    // D2: read scope is the order read rule on the shipment's own branch and warehouse; the switch
    // needs the order write rule (FEAT-SHP-01 orderAccess), as cancel does (FEAT-SHP-06 D2).
    const access = await orderAccess(tx, merchant_id, scopes, shipment);
    if (access === 'none') return null;
    // The event table has no tenant column; the join pins the event to this shop's shipment.
    const latest = await tx.shipmentEvent.findFirst({
      where: { shipment_id: shipment.id, shipment: { merchant_id } },
      orderBy: EVENT_ORDER,
      select: {
        id: true,
        raw_status: true,
        normalized_status: true,
        occurred_at: true,
        received_at: true,
        source: true,
      },
    });
    // D3: a FEAT-PUP-02 handover records the parcel as taken by the courier without moving the
    // status or adding an event, so a HANDED_OVER item of this shop's shipment closes the switch.
    const handover = await tx.pickupHandoverItem.findFirst({
      where: { shipment_id: shipment.id, merchant_id, outcome: 'HANDED_OVER' },
      select: { id: true },
    });
    const status = currentState(shipment.current_status, latest ?? undefined).status;
    const stage = switchStage([shipment.current_status, status], handover !== null);
    const writable = access === 'write';
    const accounts =
      stage === 'BEFORE_PICKUP' && writable ? await this.accounts(tx, live, shipment) : [];
    return {
      shipment_id: shipment.id,
      shipment_version: shipment.version,
      carrier_account_id: shipment.carrier_account_id,
      carrier_code: shipment.carrier_code,
      status,
      stage,
      ...switchDecision(stage, writable, accounts),
      accounts,
    } satisfies ShipmentCarrierSwitchPlan;
  }

  /**
   * D4: the shop's other accounts bound to no warehouse or to the shipment's sender warehouse,
   * oldest first, at most SWITCH_ACCOUNT_LIMIT, kept only when granted to the actor (the FEAT-SHP-02
   * rule), each with the outcome the create gate would give it now.
   */
  private async accounts(
    tx: Tx,
    actor: ActorContext,
    shipment: { carrier_account_id: string; branch_id: string | null; warehouse_id: string | null }
  ): Promise<ShipmentCarrierSwitchAccount[]> {
    const merchant_id = actor.merchantId;
    const origin = await orderOrigin(tx, merchant_id, shipment);
    if (!origin.warehouse_id) return [];
    const rows = await tx.carrierAccount.findMany({
      where: {
        merchant_id,
        id: { not: shipment.carrier_account_id },
        OR: [{ warehouse_id: null }, { warehouse_id: origin.warehouse_id }],
      },
      select: { id: true, carrier_code: true },
      orderBy: [{ created_at: 'asc' }, { id: 'asc' }],
      take: SWITCH_ACCOUNT_LIMIT,
    });
    const result: ShipmentCarrierSwitchAccount[] = [];
    for (const row of rows) {
      if (!(await actorGranted(tx, actor, row.id))) continue;
      const account = await activeAccount(tx, merchant_id, row.id);
      const refusal = account
        ? await createRefusal(tx, this.registry, this.gateway, merchant_id, account)
        : null;
      result.push({
        account_id: row.id,
        carrier_code: row.carrier_code,
        outcome: accountOutcome(account !== null, refusal),
      });
    }
    return result;
  }
}
