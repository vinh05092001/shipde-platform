import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CapabilityRegistry } from '../carrier-capabilities/capability-registry';
import { isUuid } from '../orders/order-input';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderScopes,
} from '../orders/order-scope';
import { PII_UNMASK } from '../orders/order-view';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { currentState, EVENT_ORDER } from '../tracking/tracking-view';
import { carrierLabelTarget, fetchCarrierLabel } from './label-carrier';
import { CARRIER_LABEL_GATEWAY, type CarrierLabelGateway } from './label-carrier-gateway';
import { labelValidity, readLabelVoids } from './label-validity';
import {
  assertLabelStatus,
  assertLabelValid,
  assertSender,
  CARRIER_SOURCE,
  labelView,
} from './label-view';

/** RBAC matrix "Print labels/handover"; no new permission (D1). */
export const LABEL_PERMISSION = 'shipment:print_handover';
const DENIED = 'Bạn không có quyền in nhãn vận đơn';

const SHIPMENT_SELECT = {
  id: true,
  order_id: true,
  order_code: true,
  carrier_code: true,
  carrier_account_id: true,
  tracking_code: true,
  current_status: true,
  declared_weight_g: true,
  cod_amount: true,
  created_at: true,
  branch_id: true,
  warehouse_id: true,
} as const;

const EVENT_SELECT = {
  id: true,
  raw_status: true,
  normalized_status: true,
  occurred_at: true,
  received_at: true,
  source: true,
} as const;

const ORDER_SELECT = {
  recipient_name: true,
  recipient_phone: true,
  recipient_address: true,
  recipient_ward: true,
  recipient_district: true,
  recipient_province: true,
} as const;

const SENDER_SELECT = {
  name: true,
  contact_name: true,
  contact_phone: true,
  address_line: true,
  ward: true,
  district: true,
  city: true,
  printer_paper_size: true,
  printer_dpi: true,
  printer_name: true,
} as const;

/**
 * FEAT-LBL-01: one shipment's label. A1 reads the approved normalized label in one snapshot; A2 then
 * asks the carrier (adapter `getLabel`) outside the snapshot when one is wired and allowed, and
 * serves the normalized label whenever the carrier gives none (D10).
 */
@Injectable()
export class LabelService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(CapabilityRegistry) private readonly registry: Pick<CapabilityRegistry, 'check'>,
    @Inject(CARRIER_LABEL_GATEWAY) private readonly gateway: CarrierLabelGateway
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    const outcome = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    if (outcome) {
      const { view, generated_at, target } = outcome;
      const document = target && (await fetchCarrierLabel(this.gateway, target));
      if (!document) return { view, generated_at };
      return {
        view: { ...view, source: CARRIER_SOURCE, carrier_document: document },
        generated_at,
      };
    }
    // Foreign, missing and out-of-scope shipments are refused alike; the row names no foreign data.
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'LABEL_READ_DENIED',
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        // Only a UUID correlation id is stored: a client-chosen one could carry a phone number.
        new_value: isUuid(correlationId) ? { correlation_id: correlationId } : {},
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      LABEL_PERMISSION,
      DENIED
    );
    const scopes = await orderScopes(tx, actor, permissions);
    const unmask = permissions.has(PII_UNMASK);
    const label = await loadLabel(tx, actor.merchantId, scopes, unmask, id);
    if (!label) return null;
    // D10: every A1 gate has passed; the carrier is chosen in the same snapshot, called after it.
    // FEAT-CAR-10 D6: a carrier document prints the recipient unmasked, so a reader without
    // pii:unmask gets the masked normalized label and the carrier is never asked.
    const target = unmask
      ? await carrierLabelTarget(tx, this.registry, this.gateway, actor.merchantId, {
          carrier_code: label.view.carrier_code,
          carrier_account_id: label.carrier_account_id,
          tracking_code: label.view.tracking_code,
        })
      : null;
    return { view: label.view, generated_at: await dbNow(tx), target };
  }
}

/** The database clock, so every timestamp of one snapshot agrees. */
export async function dbNow(tx: Prisma.TransactionClient) {
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return now.toISOString();
}

/**
 * One shipment's label in the caller's snapshot, or null when the id is malformed, foreign, missing
 * or out of scope. Shared by the read (FEAT-LBL-01) and print (FEAT-LBL-02); the sender row also
 * carries its warehouse's printer defaults.
 */
export async function loadLabel(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  scopes: OrderScopes,
  unmask: boolean,
  id: string
) {
  const shipment =
    isUuid(id) &&
    (await tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id },
      select: SHIPMENT_SELECT,
    }));
  if (!shipment) return null;
  // D7: the merged order read rule on the shipment's own branch and warehouse.
  const origin = await orderOrigin(tx, merchant_id, shipment);
  if (!orderInScope(scopes, origin)) return null;
  // D4: the status /tracking reports (latest event, else the stored row) and the stored row
  // must both allow a label; the event table has no tenant column, the join pins it to the shop.
  const latest = await tx.shipmentEvent.findFirst({
    where: { shipment_id: shipment.id, shipment: { merchant_id } },
    orderBy: EVENT_ORDER,
    select: EVENT_SELECT,
  });
  const status = currentState(shipment.current_status, latest ?? undefined).status;
  assertLabelStatus(status, shipment.current_status);
  // FEAT-LBL-03 D8: a void recorded for the current waybill refuses the label too.
  const voids = await readLabelVoids(tx, merchant_id, shipment.id);
  assertLabelValid(labelValidity([shipment.current_status, status], shipment, voids));
  const order = await tx.order.findFirst({
    where: { id: shipment.order_id, merchant_id },
    select: ORDER_SELECT,
  });
  if (!order) return null;
  // D5: the sender is the warehouse row the shipment's stored id or code resolves to.
  const sender = origin.warehouse_id
    ? await tx.warehouse.findFirst({
        where: { id: origin.warehouse_id, merchant_id },
        select: SENDER_SELECT,
      })
    : null;
  const checked = assertSender(sender);
  return {
    view: labelView({ ...shipment, current_status: status }, order, checked, unmask),
    sender: checked,
    carrier_account_id: shipment.carrier_account_id,
  };
}
