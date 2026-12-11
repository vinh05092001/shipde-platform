import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from './tracking-actor';
import { eventsPage } from './tracking-events';
import { eventPage, normalizeWaybill, trackingCarrier } from './tracking-lookup';
import { EVENT_ORDER, MAX_EVENTS, eventView, trackingView } from './tracking-view';
import { auditCorrelationId } from '../audit/audit-correlation';
import { isFailedDelivery } from '../tracking-poll/version-mapping';

/** RBAC matrix "Track/view exceptions"; no new permission. */
export const TRACK_PERMISSION = 'shipment:track_exceptions';

const SHIPMENT_SELECT = {
  id: true,
  order_id: true,
  carrier_code: true,
  tracking_code: true,
  current_status: true,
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

type ShipmentRow = Prisma.ShipmentGetPayload<{ select: typeof SHIPMENT_SELECT }>;
type Authorized = Awaited<ReturnType<typeof readTrackingActor>>;

/**
 * FEAT-TRK-04: one shipment's event timeline, derived current state and freshness (A1), the same
 * view found by waybill (A2 D8) and older events page by page (A2 D9). Each read is one
 * RepeatableRead snapshot: session, grants, scope rows, shipment, events and clock agree.
 */
@Injectable()
export class TrackingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    const outcome = await inScopeSnapshot(this.db, async (tx) => {
      const auth = await readTrackingActor(tx, this.rbac, actor, TRACK_PERMISSION);
      return this.timeline(tx, auth, await this.byId(tx, auth, id));
    });
    return outcome ?? this.deny(actor, isUuid(id) ? id.toLowerCase() : 'invalid-id', correlationId);
  }

  /** D8: permission first, then the carrier filter (400), then the code; misses are the same 404. */
  async readByWaybill(
    actor: ActorContext,
    waybill: string,
    carrier: unknown,
    correlationId: string
  ) {
    const outcome = await inScopeSnapshot(this.db, async (tx) => {
      const auth = await readTrackingActor(tx, this.rbac, actor, TRACK_PERMISSION);
      const carrier_code = trackingCarrier(carrier);
      const tracking_code = normalizeWaybill(waybill);
      const shipment =
        tracking_code &&
        (await tx.shipment.findFirst({
          where: { merchant_id: auth.actor.merchantId, tracking_code, carrier_code },
          select: SHIPMENT_SELECT,
        }));
      return this.timeline(tx, auth, shipment || null);
    });
    // The typed code is free text: the denial row names the lookup kind, never the value.
    return outcome ?? this.deny(actor, 'waybill', correlationId);
  }

  /** D9: permission first, then the page parameters (400), then the shipment and its scope. */
  async readEvents(
    actor: ActorContext,
    id: string,
    query: Record<string, unknown>,
    correlationId: string
  ) {
    const outcome = await inScopeSnapshot(this.db, async (tx) => {
      const auth = await readTrackingActor(tx, this.rbac, actor, TRACK_PERMISSION);
      const page = eventPage(query);
      const shipment = await this.byId(tx, auth, id);
      if (!shipment || !(await this.inScope(tx, auth, shipment))) return null;
      const { events, next_cursor } = await eventsPage(
        tx,
        auth.actor.merchantId,
        shipment.id,
        page
      );
      return {
        data: { shipment_id: shipment.id, events: events.map(eventView), next_cursor },
        page_size: page.limit,
      };
    });
    return outcome ?? this.deny(actor, isUuid(id) ? id.toLowerCase() : 'invalid-id', correlationId);
  }

  private async byId(tx: Prisma.TransactionClient, auth: Authorized, id: string) {
    if (!isUuid(id)) return null;
    return tx.shipment.findFirst({
      where: { id: id.toLowerCase(), merchant_id: auth.actor.merchantId },
      select: SHIPMENT_SELECT,
    });
  }

  /** D6: the merged order read rule on the shipment's own branch and warehouse. */
  private async inScope(tx: Prisma.TransactionClient, auth: Authorized, shipment: ShipmentRow) {
    const scopes = await orderScopes(tx, auth.actor, auth.permissions);
    return orderInScope(scopes, await orderOrigin(tx, auth.actor.merchantId, shipment));
  }

  private async timeline(
    tx: Prisma.TransactionClient,
    auth: Authorized,
    shipment: ShipmentRow | null
  ) {
    if (!shipment || !(await this.inScope(tx, auth, shipment))) return null;
    const merchant_id = auth.actor.merchantId;
    // The event table has no tenant column; the join pins every event to this shop's shipment.
    const where = { shipment_id: shipment.id, shipment: { merchant_id } };
    const events = await tx.shipmentEvent.findMany({
      where,
      orderBy: EVENT_ORDER,
      take: MAX_EVENTS,
      select: EVENT_SELECT,
    });
    const stats = await tx.shipmentEvent.aggregate({
      where,
      _count: { _all: true },
      _max: { received_at: true },
    });
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const failedDelivery = await isFailedDelivery(tx, shipment.carrier_code, events[0]);
    return {
      view: trackingView(
        shipment,
        events,
        stats._count._all,
        stats._max.received_at,
        now,
        failedDelivery
      ),
      evaluated_at: now.toISOString(),
    };
  }

  /**
   * Foreign, missing and out-of-scope shipments are refused alike, with one denial row that names
   * no foreign row. The correlation id is kept only when it is a UUID (a client may send any token).
   */
  private async deny(actor: ActorContext, entityId: string, correlationId: string): Promise<never> {
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'TRACKING_READ_DENIED',
        entity_type: 'Shipment',
        entity_id: entityId,
        new_value: { correlation_id: auditCorrelationId(correlationId) },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }
}
