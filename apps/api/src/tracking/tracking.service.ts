import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from './tracking-actor';
import { EVENT_ORDER, MAX_EVENTS, trackingView } from './tracking-view';
import { auditCorrelationId } from '../audit/audit-correlation';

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

/** FEAT-TRK-04 A1: one shipment's event timeline, derived current state and freshness. */
@Injectable()
export class TrackingService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, id: string, correlationId: string) {
    const merchant_id = actor.merchantId;
    // One RepeatableRead snapshot: session, grants, scope rows, shipment, events and clock agree.
    const outcome = await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, id));
    if (outcome) return outcome;
    // Foreign, missing and out-of-scope shipments are refused alike; the denial names no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'TRACKING_READ_DENIED',
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        new_value: { correlation_id: auditCorrelationId(correlationId) },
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
      TRACK_PERMISSION
    );
    const merchant_id = actor.merchantId;
    const shipment =
      isUuid(id) &&
      (await tx.shipment.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: SHIPMENT_SELECT,
      }));
    if (!shipment) return null;
    // D6: the merged order read rule on the shipment's own branch and warehouse.
    const scopes = await orderScopes(tx, actor, permissions);
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, shipment))) return null;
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
    return {
      view: trackingView(shipment, events, stats._count._all, stats._max.received_at, now),
      evaluated_at: now.toISOString(),
    };
  }
}
