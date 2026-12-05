import type { Prisma } from '@prisma/client';
import { isUuid } from '../orders/order-input';
import { orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import type { ActorContext } from '../rbac/rbac.dto';
import { MAX_TIERS, routeType, vietnamDate } from './expected-fee-calc';
import type { FeeInputs } from './expected-fee-view';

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

type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof SHIPMENT_SELECT }>;

/** Everything one expected-fee calculation read, as FEAT-AUD-08 snapshots it into a run. */
export interface FeeRead extends FeeInputs {
  shipment: ShipmentRow;
  /** The resolved origin warehouse row id and its province as stored (`warehouses.city`). */
  origin: { warehouse_id: string | null; province: string | null };
  /** The source order and its recipient province as stored. */
  destination: { order_id: string; province: string | null };
  /** The shipment's Vietnam calendar date the rate card was selected for (D3). */
  rate_date: string;
}

/**
 * The shop's shipment when the actor may read it under the order read rule, else null. Foreign,
 * missing, out-of-scope and malformed ids are all null, so callers answer one 404.
 */
export async function shipmentInScope(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permissions: Set<string>,
  id: string
) {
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
  return orderInScope(scopes, origin) ? { shipment, origin } : null;
}

/**
 * FEAT-AUD-01 A1 reads, shared with FEAT-AUD-08: the in-scope shipment, its route, the rate cards in
 * force on its date and the single card's tiers for the route. Run inside the caller's snapshot.
 */
export async function readFeeInputs(
  tx: Prisma.TransactionClient,
  actor: ActorContext,
  permissions: Set<string>,
  id: string
): Promise<FeeRead | null> {
  const found = await shipmentInScope(tx, actor, permissions, id);
  if (!found) return null;
  const { shipment, origin } = found;
  const merchant_id = actor.merchantId;
  const originProvince = await warehouseProvince(tx, merchant_id, origin.warehouse_id);
  const destination = await recipientProvince(tx, merchant_id, shipment.order_id);
  const route = routeType(originProvince, destination);
  // D3: the card in force on the shipment's Vietnam calendar date; two rows mean an overlap.
  const rate_date = vietnamDate(shipment.created_at);
  const date = new Date(`${rate_date}T00:00:00.000Z`);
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
  return {
    shipment,
    cards,
    route,
    tiers,
    origin: { warehouse_id: origin.warehouse_id, province: originProvince },
    destination: { order_id: shipment.order_id, province: destination },
    rate_date,
  };
}

async function warehouseProvince(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  id: string | null
) {
  if (!id) return null;
  const row = await tx.warehouse.findFirst({ where: { id, merchant_id }, select: { city: true } });
  return row?.city ?? null;
}

async function recipientProvince(tx: Prisma.TransactionClient, merchant_id: string, id: string) {
  const row = await tx.order.findFirst({
    where: { id, merchant_id },
    select: { recipient_province: true },
  });
  return row?.recipient_province ?? null;
}
