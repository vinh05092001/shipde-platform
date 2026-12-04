import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { MAX_TIERS, routeType, vietnamDate } from './expected-fee-calc';
import { expectedFeeView, type FeeInputs } from './expected-fee-view';

/** RBAC matrix "Run/review audit" plus "View contract rates": the result reveals tier prices (D2). */
export const RUN_AUDIT_PERMISSION = 'reconciliation:run_review_audit';
export const VIEW_RATES_PERMISSION = 'reconciliation:view_contract_rates';
const DENIED = 'Bạn không có quyền xem cước dự kiến';

const SHIPMENT_SELECT = {
  id: true,
  order_id: true,
  carrier_code: true,
  carrier_account_id: true,
  tracking_code: true,
  current_status: true,
  branch_id: true,
  warehouse_id: true,
  declared_weight_g: true,
  charged_weight_g: true,
  dimensions: true,
  created_at: true,
} as const;

const CARD_SELECT = {
  id: true,
  version: true,
  effective_from: true,
  effective_to: true,
  volumetric_divisor: true,
} as const;

const TIER_SELECT = {
  weight_from_g: true,
  weight_to_g: true,
  base_fee: true,
  step_fee: true,
  step_weight_g: true,
} as const;

type Tx = Prisma.TransactionClient;
type LiveActor = Awaited<ReturnType<typeof readTrackingActor>>['actor'];
type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof SHIPMENT_SELECT }>;

/** One shipment's fee inputs, read in the caller's snapshot after session, permissions and scope. */
export interface FeeSnapshot {
  tx: Tx;
  actor: LiveActor;
  shipment: ShipmentRow;
  inputs: FeeInputs;
}

/** FEAT-AUD-01 A1: one shipment's expected base freight from the shop's rate card. Read-only. */
@Injectable()
export class ExpectedFeeService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    return this.readShipment(actor, id, correlationId, 'EXPECTED_FEE_READ_DENIED', (s) =>
      expectedFeeView(s.inputs)
    );
  }

  /**
   * One RepeatableRead snapshot: session, grants, scope, shipment, rate card and tiers agree, and
   * `build` reads anything else in the same snapshot (FEAT-AUD-03 reuses it). A null from `build`
   * is a denial like a foreign shipment. A null `correlationId` keeps the denial audit free of
   * any correlation value (FEAT-AUD-03 AC-AUD-03-04).
   */
  async readShipment<T>(
    actor: ActorContext,
    id: string,
    correlationId: string | null,
    deniedAction: string,
    build: (s: FeeSnapshot) => T | null | Promise<T | null>
  ): Promise<{ view: T; evaluated_at: string }> {
    const merchant_id = actor.merchantId;
    const outcome = await inScopeSnapshot(this.db, async (tx) => {
      const snap = await this.snapshot(tx, actor, id);
      const view = snap && (await build(snap));
      if (view === null || view === undefined) return null;
      const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      return { view, evaluated_at: now.toISOString() };
    });
    if (outcome) return outcome;
    // Foreign, missing and out-of-scope shipments are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: deniedAction,
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        // A client correlation id may hold a phone number: only a UUID is kept (no PII in audit).
        new_value: {
          correlation_id: correlationId && isUuid(correlationId) ? correlationId : null,
        },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }

  private async snapshot(
    tx: Tx,
    sessionActor: ActorContext,
    id: string
  ): Promise<FeeSnapshot | null> {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      RUN_AUDIT_PERMISSION,
      DENIED
    );
    if (!permissions.has(VIEW_RATES_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
    const merchant_id = actor.merchantId;
    const shipment =
      isUuid(id) &&
      (await tx.shipment.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: SHIPMENT_SELECT,
      }));
    if (!shipment) return null;
    const scopes = await orderScopes(tx, actor, permissions);
    const origin = await orderOrigin(tx, merchant_id, shipment);
    if (!orderInScope(scopes, origin)) return null;
    const route = routeType(
      await this.warehouseProvince(tx, merchant_id, origin.warehouse_id),
      await this.recipientProvince(tx, merchant_id, shipment.order_id)
    );
    // D3: the card in force on the shipment's Vietnam calendar date; two rows mean an overlap.
    const date = new Date(`${vietnamDate(shipment.created_at)}T00:00:00.000Z`);
    const cards = await tx.rateCard.findMany({
      where: {
        merchant_id,
        carrier_account_id: shipment.carrier_account_id,
        effective_from: { lte: date },
        OR: [{ effective_to: null }, { effective_to: { gte: date } }],
      },
      orderBy: [{ effective_from: 'desc' }, { id: 'asc' }],
      take: 2,
      select: CARD_SELECT,
    });
    // Tiers have no tenant column; the join pins them to this shop's card.
    const tiers =
      cards.length === 1 && route
        ? await tx.rateTier.findMany({
            where: { rate_card_id: cards[0].id, route_type: route, rate_card: { merchant_id } },
            orderBy: [{ weight_from_g: 'asc' }, { id: 'asc' }],
            take: MAX_TIERS + 1,
            select: TIER_SELECT,
          })
        : [];
    return { tx, actor, shipment, inputs: { shipment, cards, route, tiers } };
  }

  private async warehouseProvince(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    id: string | null
  ) {
    if (!id) return null;
    const row = await tx.warehouse.findFirst({
      where: { id, merchant_id },
      select: { city: true },
    });
    return row?.city ?? null;
  }

  private async recipientProvince(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
    const row = await tx.order.findFirst({
      where: { id, merchant_id },
      select: { recipient_province: true },
    });
    return row?.recipient_province ?? null;
  }
}
