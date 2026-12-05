import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot, orderInScope, orderOrigin, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { assertLiveSession } from '../tracking/tracking-actor';
import { TRACK_PERMISSION } from '../tracking/tracking.service';
import { EVENT_ORDER } from '../tracking/tracking-view';
import {
  isTokenShape,
  LINK_TTL_DAYS,
  MAX_RECIPIENT_EVENTS,
  newToken,
  recipientView,
  tokenHash,
} from './recipient-view';

const DAY_MS = 24 * 3600 * 1000;

const SHIPMENT_SELECT = {
  carrier_code: true,
  tracking_code: true,
  current_status: true,
} as const;

const EVENT_SELECT = {
  id: true,
  raw_status: true,
  normalized_status: true,
  occurred_at: true,
  received_at: true,
  source: true,
} as const;

/** Audit rows keep a correlation id only in the server's UUID form (a client id may hold PII). */
function auditCorrelation(id: string) {
  return isUuid(id) ? { correlation_id: id.toLowerCase() } : {};
}

function notFound(message: string): never {
  throw new CanonicalApiException(HttpStatus.NOT_FOUND, 'RESOURCE_NOT_FOUND', message);
}

/** One audit row naming the shipment; never the token or its hash. */
async function audit(
  db: Pick<Prisma.TransactionClient, 'auditLog'>,
  actor: ActorContext,
  action: string,
  entity: string,
  value: object
) {
  await db.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      actor: actor.userId,
      action,
      entity_type: 'Shipment',
      entity_id: entity,
      new_value: value as Prisma.InputJsonObject,
    },
  });
}

async function dbNow(tx: Prisma.TransactionClient) {
  const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
  return now;
}

/** FEAT-RECIP-01 A1: staff issue a protected link; the link holder reads a minimal tracking view. */
@Injectable()
export class RecipientLinkService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** D4: issue one link for a shipment the actor may track. The token is returned once. */
  async issue(actor: ActorContext, id: string, correlationId: string) {
    const issued = await inScopeSnapshot(this.db, (tx) =>
      this.create(tx, actor, id, correlationId)
    );
    if (issued) return issued;
    // Foreign, missing, out-of-scope and malformed ids are refused alike (as getTracking).
    const entity = isUuid(id) ? id.toLowerCase() : 'invalid-id';
    await audit(this.db, actor, 'RECIPIENT_LINK_DENIED', entity, auditCorrelation(correlationId));
    return notFound('Không tìm thấy vận đơn');
  }

  private async create(
    tx: Prisma.TransactionClient,
    actor: ActorContext,
    id: string,
    correlationId: string
  ) {
    // A write: the live session, then the locked actor, role and permissions; permission first.
    await assertLiveSession(tx, actor);
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(TRACK_PERMISSION))
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền chia sẻ hành trình');
    const merchant_id = actorSnapshot.merchantId;
    if (!merchant_id || merchant_id !== actor.merchantId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const shipment =
      isUuid(id) &&
      (await tx.shipment.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: { id: true, branch_id: true, warehouse_id: true },
      }));
    if (!shipment) return null;
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    if (!orderInScope(scopes, await orderOrigin(tx, merchant_id, shipment))) return null;
    const token = newToken();
    const expires = new Date((await dbNow(tx)).getTime() + LINK_TTL_DAYS * DAY_MS);
    const link = await tx.recipientTrackingLink.create({
      data: {
        merchant_id,
        shipment_id: shipment.id,
        token_hash: tokenHash(token),
        expires_at: expires,
        created_by: actor.userId,
      },
      select: { id: true },
    });
    const expires_at = expires.toISOString();
    // In the same transaction: a link never exists without its audit row.
    await audit(tx, actor, 'RECIPIENT_LINK_CREATED', shipment.id, {
      link_id: link.id,
      expires_at,
      ...auditCorrelation(correlationId),
    });
    return { link_id: link.id, shipment_id: shipment.id, token, expires_at };
  }

  /**
   * D6: the public read. A malformed, unknown, expired or revoked token is the same 404, decided
   * against the database clock in one RepeatableRead snapshot with the shipment and its events.
   */
  async read(token: unknown) {
    const view = isTokenShape(token)
      ? await inScopeSnapshot(this.db, (tx) => this.snapshot(tx, tokenHash(token)))
      : null;
    return view ?? notFound('Liên kết theo dõi không hợp lệ hoặc đã hết hạn');
  }

  private async snapshot(tx: Prisma.TransactionClient, token_hash: string) {
    const link = await tx.recipientTrackingLink.findUnique({
      where: { token_hash },
      select: { merchant_id: true, shipment_id: true, expires_at: true, revoked_at: true },
    });
    const now = await dbNow(tx);
    if (!link || link.revoked_at || link.expires_at.getTime() <= now.getTime()) return null;
    const merchant_id = link.merchant_id;
    const shipment = await tx.shipment.findFirst({
      where: { id: link.shipment_id, merchant_id },
      select: SHIPMENT_SELECT,
    });
    if (!shipment) return null;
    // Events are reached only through the link's own shop and shipment.
    const where = { shipment_id: link.shipment_id, shipment: { merchant_id } };
    const events = await tx.shipmentEvent.findMany({
      where,
      orderBy: EVENT_ORDER,
      take: MAX_RECIPIENT_EVENTS,
      select: EVENT_SELECT,
    });
    const stats = await tx.shipmentEvent.aggregate({
      where,
      _count: { _all: true },
      _max: { received_at: true },
    });
    return {
      view: recipientView(
        shipment,
        events,
        stats._count._all,
        stats._max.received_at,
        now,
        link.expires_at
      ),
      evaluated_at: now.toISOString(),
    };
  }
}
