import type { CarrierCodeEnum, Prisma, ShipmentCreateCommand } from '@prisma/client';
import { projectViettelHistory } from '../viettel-post/viettel-status';
import { versionContent } from '../shipment-drafts/shipment-draft-access';
import type { DraftContent } from '../shipment-drafts/shipment-draft-input';

type Tx = Prisma.TransactionClient;
type Order = {
  id: string;
  order_code: string;
  branch_id: string | null;
  warehouse_id: string | null;
};

/** The carrier waybill as `shipments.tracking_code` stores it: upper case, no spaces. */
export const trackingCode = (waybill: string) => waybill.toUpperCase();

/**
 * The `shipments` row of a created command (FEAT-SHP-02 D11): the booked draft version's parcel, the
 * order's stored branch and warehouse (so the shipment falls under the order's scope rule), the
 * command's carrier account. The status keeps its default, as the FEAT-SHP-04 waybill link does.
 */
export function shipmentData(
  command: Pick<ShipmentCreateCommand, 'merchant_id' | 'carrier_account_id'>,
  order: Order,
  carrier_code: CarrierCodeEnum,
  waybill: string,
  content: DraftContent,
  user_id: string | null
) {
  return {
    merchant_id: command.merchant_id,
    branch_id: order.branch_id,
    warehouse_id: order.warehouse_id,
    order_id: order.id,
    order_code: order.order_code,
    carrier_code,
    carrier_account_id: command.carrier_account_id,
    tracking_code: trackingCode(waybill),
    declared_weight_g: content.weight_gram,
    ...(content.length_cm !== null && {
      dimensions: { length: content.length_cm, width: content.width_cm, height: content.height_cm },
    }),
    cod_amount: BigInt(content.cod_vnd),
    last_modified_by: user_id ?? 'system',
  };
}

/**
 * Writes the shipment of a command that just became CREATED, in the snapshot that recorded it, and
 * links it to the command. Returns null without writing when the shop already has a shipment with
 * that tracking code: the carrier's waybill still stands, only no second row is made.
 */
export async function materialiseShipment(
  tx: Tx,
  command: ShipmentCreateCommand,
  waybill: string,
  user_id: string | null
): Promise<string | null> {
  const { merchant_id } = command;
  const taken = await tx.shipment.findFirst({
    where: { merchant_id, tracking_code: trackingCode(waybill) },
    select: { id: true },
  });
  if (taken) return null;
  const draft = await tx.shipmentDraft.findFirstOrThrow({
    where: { id: command.draft_id, merchant_id },
    select: {
      order: { select: { id: true, order_code: true, branch_id: true, warehouse_id: true } },
    },
  });
  const account = await tx.carrierAccount.findFirstOrThrow({
    where: { id: command.carrier_account_id, merchant_id },
    select: { carrier_code: true, environment: true },
  });
  const version = await tx.shipmentDraftVersion.findFirstOrThrow({
    where: { draft_id: command.draft_id, merchant_id, version: command.draft_version },
  });
  const data = shipmentData(
    command,
    draft.order,
    account.carrier_code,
    waybill,
    versionContent(version),
    user_id
  );
  const shipment = await tx.shipment.create({ data, select: { id: true } });
  if (account.carrier_code === 'VIETTEL_POST' && account.environment) {
    await projectViettelHistory(tx, shipment.id, {
      merchant_id,
      carrier_account_id: command.carrier_account_id,
      environment: account.environment,
      waybill: data.tracking_code,
    });
  }
  await tx.shipmentCreateCommand.updateMany({
    where: { id: command.id, merchant_id },
    data: { shipment_id: shipment.id },
  });
  return shipment.id;
}
