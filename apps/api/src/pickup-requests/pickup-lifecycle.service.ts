import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { encodeCursor, listQuery } from './pickup-list-input';
import {
  authorize,
  PICKUP_PERMISSION,
  pickupReadable,
  pickupReadableWhere,
  pickupScopes,
  pickupView,
  pickupWritable,
  toPickupView,
  VIEW_INCLUDE,
} from './pickup-request-access';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type Tx = Prisma.TransactionClient;

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy yêu cầu lấy hàng');
}

/** FEAT-PUP-01 A2: cancel a request before the courier comes (D10) and list a day's requests (D11). */
@Injectable()
export class PickupLifecycleService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Cancels a REQUESTED pickup and releases its shipments; a cancelled one is returned again. */
  async cancel(actor: ActorContext, id: string, cid: string) {
    const data = await inScopeSnapshot(this.db, (tx) => this.transition(tx, actor, id, cid));
    return { data, meta: { correlation_id: cid } };
  }

  /**
   * One RepeatableRead snapshot: locked permission and scopes, the stored request's read (404) and
   * write (403) rule, then the state. The status update touches the request row, so a concurrent
   * handover of it fails serialization and is retried against the cancelled state (D9).
   */
  private async transition(tx: Tx, actor: ActorContext, id: string, cid: string) {
    const merchant_id = actor.merchantId;
    const scopes = await authorize(this.rbac, tx, actor);
    const request = isUuid(id)
      ? await tx.pickupRequest.findFirst({
          where: { id: id.toLowerCase(), merchant_id },
          select: { id: true, status: true, warehouse_id: true, carrier_account_id: true },
        })
      : null;
    if (!request) notFound();
    const origin = { branch_id: null, warehouse_id: request.warehouse_id };
    if (!pickupReadable(scopes, origin, request.carrier_account_id)) notFound();
    if (!pickupWritable(scopes, origin, request.carrier_account_id))
      throw new CanonicalApiException(
        403,
        'SCOPE_FORBIDDEN',
        'Bạn không được hủy yêu cầu lấy hàng của kho hoặc tài khoản hãng này'
      );
    // Idempotent by state: a repeat returns the cancelled request and writes nothing.
    if (request.status === 'CANCELLED') return pickupView(tx, merchant_id, request.id);
    if (request.status !== 'REQUESTED')
      throw new CanonicalApiException(
        409,
        'PICKUP_CANCEL_NOT_ALLOWED',
        'Yêu cầu lấy hàng đã bàn giao, không thể hủy',
        false,
        'RELOAD'
      );
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const moved = await tx.pickupRequest.updateMany({
      where: { id: request.id, merchant_id, status: 'REQUESTED' },
      data: { status: 'CANCELLED', cancelled_at: now, cancelled_by: actor.userId },
    });
    if (moved.count !== 1) throw new Error('pickup request changed during cancel');
    // Every shipment leaves the request, so it can be booked again (D5, D10).
    const released = await tx.pickupRequestItem.updateMany({
      where: { merchant_id, pickup_request_id: request.id, released_at: null },
      data: { released_at: now },
    });
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'PICKUP_REQUEST_CANCEL',
        entity_type: 'PickupRequest',
        entity_id: request.id,
        new_value: {
          ...(UUID.test(cid) && { correlation_id: cid }),
          warehouse_id: request.warehouse_id,
          carrier_account_id: request.carrier_account_id,
          released_count: released.count,
        },
      },
    });
    return pickupView(tx, merchant_id, request.id);
  }

  /**
   * Lists one pickup date's requests in window-start and id order. Read-only: session, user and
   * permissions are ordinary reads in the snapshot. The read scope is part of the query, so a page
   * never holds a request the actor cannot read.
   */
  async list(sessionActor: ActorContext, rawQuery: unknown, cid: string) {
    const merchant_id = sessionActor.merchantId;
    const query = listQuery(rawQuery);
    const rows = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const read = await readTrackingActor(tx, this.rbac, sessionActor, PICKUP_PERMISSION);
      const scopes = await pickupScopes(tx, read.actor, read.permissions);
      const after = query.after;
      return tx.pickupRequest.findMany({
        where: {
          AND: [
            { merchant_id, pickup_date: new Date(`${query.pickup_date}T00:00:00Z`) },
            pickupReadableWhere(scopes),
            query.warehouse_id ? { warehouse_id: query.warehouse_id } : {},
            query.status ? { status: query.status } : {},
            after
              ? {
                  OR: [
                    { window_start: { gt: after.window_start } },
                    { window_start: after.window_start, id: { gt: after.id } },
                  ],
                }
              : {},
          ],
        },
        include: VIEW_INCLUDE,
        orderBy: [{ window_start: 'asc' }, { id: 'asc' }],
        take: query.limit + 1,
      });
    });
    const page = rows.slice(0, query.limit);
    const last = page.at(-1);
    const next_cursor = rows.length > query.limit && last ? encodeCursor(last) : null;
    return { data: page.map(toPickupView), meta: { correlation_id: cid, next_cursor } };
  }
}
