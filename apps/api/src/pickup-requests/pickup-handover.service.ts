import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PickupHandover } from '@shipde/contracts';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { handoverDue, handoverIdentity, handoverInput } from './pickup-handover-input';
import {
  authorize,
  PICKUP_PERMISSION,
  pickupReadable,
  pickupScopes,
  pickupWritable,
  type PickupScopes,
} from './pickup-request-access';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
type Tx = Prisma.TransactionClient;
type Keyed = { merchant_id: string; idempotency_key: string; request_hash: string };
type StoredRequest = {
  id: string;
  warehouse_id: string;
  carrier_account_id: string;
  pickup_date: Date;
  status: string;
};

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy yêu cầu lấy hàng');
}

function conflict(code: string, message: string, next: string, fields?: CanonicalFieldError[]) {
  return new CanonicalApiException(409, code, message, false, next, fields);
}

const isUniqueViolation = (error: unknown) =>
  error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';

/** D2: the stored request, when it exists in the shop and is readable by these scopes. */
async function readableRequest(tx: Tx, merchant_id: string, id: string, scopes: PickupScopes) {
  const request: StoredRequest | null = isUuid(id)
    ? await tx.pickupRequest.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        select: {
          id: true,
          warehouse_id: true,
          carrier_account_id: true,
          pickup_date: true,
          status: true,
        },
      })
    : null;
  const origin = { branch_id: null, warehouse_id: request?.warehouse_id ?? null };
  return request && pickupReadable(scopes, origin, request.carrier_account_id) ? request : null;
}

/** The stored handover with its per-shipment outcomes, as the contract types it. */
async function handoverView(tx: Tx, merchant_id: string, id: string): Promise<PickupHandover> {
  const row = await tx.pickupHandover.findFirst({
    where: { id, merchant_id },
    include: {
      items: {
        where: { merchant_id },
        select: { shipment_id: true, outcome: true },
        orderBy: { shipment_id: 'asc' },
      },
    },
  });
  if (!row) throw new Error('pickup handover missing');
  return {
    id: row.id,
    pickup_request_id: row.pickup_request_id,
    status: row.status as PickupHandover['status'],
    expected_count: row.expected_count,
    handed_over_count: row.handed_over_count,
    missing_count: row.expected_count - row.handed_over_count,
    items: row.items.map(({ shipment_id, outcome }) => ({
      shipment_id,
      outcome: outcome as PickupHandover['items'][number]['outcome'],
    })),
    recorded_by: row.recorded_by,
    recorded_at: row.recorded_at.toISOString(),
  };
}

/** FEAT-PUP-02 A1: record the parcels handed to the courier against the request, and read it. */
@Injectable()
export class PickupHandoverService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Records the handover once per request, or replays the one this key already names (D5). */
  async record(actor: ActorContext, id: string, body: unknown, key: unknown, cid: string) {
    const input = handoverInput(body, key);
    const keyed = { merchant_id: actor.merchantId, idempotency_key: input.idempotency_key };
    for (let attempt = 1; ; attempt++) {
      try {
        const data = await inScopeSnapshot(this.db, (tx) =>
          this.insert(tx, actor, id, input.handed_over_shipment_ids, keyed, cid)
        );
        return { data, meta: { correlation_id: cid } };
      } catch (error) {
        // A concurrent handover of this request or with this key committed after the snapshot
        // began: one more snapshot replays it or reports the conflict.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          throw conflict('HANDOVER_ALREADY_RECORDED', 'Đã ghi nhận bàn giao', 'RELOAD');
      }
    }
  }

  /**
   * One RepeatableRead snapshot decides the handover: permission and scope over the stored request,
   * then the key, then the one-handover rule, the date and the handed-over set (D2–D6).
   */
  private async insert(
    tx: Tx,
    actor: ActorContext,
    id: string,
    handed: string[],
    key: Omit<Keyed, 'request_hash'>,
    cid: string
  ) {
    const { merchant_id } = key;
    const scopes = await authorize(this.rbac, tx, actor);
    const request = await readableRequest(tx, merchant_id, id, scopes);
    if (!request) notFound();
    const origin = { branch_id: null, warehouse_id: request.warehouse_id };
    if (!pickupWritable(scopes, origin, request.carrier_account_id))
      throw new CanonicalApiException(
        403,
        'SCOPE_FORBIDDEN',
        'Bạn không được bàn giao hàng cho kho hoặc tài khoản hãng này'
      );
    const identity = handoverIdentity(request.id, handed);
    const request_hash = createHash('sha256').update(identity).digest('hex');
    const prior = await tx.pickupHandover.findFirst({
      where: { merchant_id, idempotency_key: key.idempotency_key },
      select: { id: true, request_hash: true },
    });
    if (prior && prior.request_hash !== request_hash)
      throw conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    // The hash covers this request id, so a replay returns only this request's handover.
    if (prior) return handoverView(tx, merchant_id, prior.id);
    const recorded = await tx.pickupHandover.findFirst({
      where: { merchant_id, pickup_request_id: request.id },
      select: { id: true },
    });
    if (recorded) throw conflict('HANDOVER_ALREADY_RECORDED', 'Đã ghi nhận bàn giao', 'RELOAD');
    // FEAT-PUP-01 D9: a cancelled request takes no handover.
    if (request.status !== 'REQUESTED')
      throw conflict('PICKUP_NOT_OPEN', 'Yêu cầu lấy hàng đã bị hủy', 'RELOAD');
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    if (!handoverDue(request.pickup_date, now))
      throw conflict('PICKUP_NOT_DUE', 'Chưa đến ngày lấy hàng', 'WAIT');
    const open = await tx.pickupRequestItem.findMany({
      where: { merchant_id, pickup_request_id: request.id, released_at: null },
      select: { shipment_id: true },
    });
    const expected = new Set(open.map((item) => item.shipment_id));
    const unexpected = handed.flatMap((shipment, i) =>
      expected.has(shipment)
        ? []
        : [
            {
              field: `handed_over_shipment_ids[${i}]`,
              code: 'NOT_IN_REQUEST',
              message: 'Vận đơn không thuộc yêu cầu lấy hàng',
            },
          ]
    );
    if (!expected.size || unexpected.length)
      throw conflict(
        'HANDOVER_NOT_ALLOWED',
        'Có vận đơn không thể bàn giao theo yêu cầu này',
        'FIX_FIELDS',
        unexpected
      );
    return this.store(tx, actor, request.id, [...expected], new Set(handed), {
      ...key,
      request_hash,
      cid,
      now,
    });
  }

  /** Stores the handover and its outcomes, releases missing shipments (D6) and audits ids only. */
  private async store(
    tx: Tx,
    actor: ActorContext,
    pickup_request_id: string,
    expected: string[],
    handed: Set<string>,
    { cid, now, ...keyed }: Keyed & { cid: string; now: Date }
  ) {
    const { merchant_id } = keyed;
    const missing = expected.filter((shipment) => !handed.has(shipment));
    const counts = { expected_count: expected.length, handed_over_count: handed.size };
    // FEAT-PUP-01 D9: the request is handed over. Updating its row makes a concurrent cancel of it
    // fail serialization, so the two never both commit.
    const moved = await tx.pickupRequest.updateMany({
      where: { id: pickup_request_id, merchant_id, status: 'REQUESTED' },
      data: { status: 'HANDED_OVER' },
    });
    if (moved.count !== 1) throw new Error('pickup request changed during handover');
    const created = await tx.pickupHandover.create({
      data: {
        ...keyed,
        ...counts,
        pickup_request_id,
        status: missing.length ? 'PARTIAL' : 'COMPLETE',
        recorded_by: actor.userId,
      },
      select: { id: true },
    });
    await tx.pickupHandoverItem.createMany({
      data: expected.map((shipment_id) => ({
        merchant_id,
        handover_id: created.id,
        shipment_id,
        outcome: handed.has(shipment_id) ? 'HANDED_OVER' : 'MISSING',
      })),
    });
    // A parcel the courier did not take leaves the request, so it can be booked again.
    if (missing.length)
      await tx.pickupRequestItem.updateMany({
        where: { merchant_id, pickup_request_id, shipment_id: { in: missing }, released_at: null },
        data: { released_at: now },
      });
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'PICKUP_HANDOVER_RECORD',
        entity_type: 'PickupHandover',
        entity_id: created.id,
        new_value: {
          ...(UUID.test(cid) && { correlation_id: cid }),
          pickup_request_id,
          ...counts,
          missing_count: missing.length,
        },
      },
    });
    return handoverView(tx, merchant_id, created.id);
  }

  /**
   * Reads the handover of one request. Read-only: session, user and permissions are ordinary reads
   * in the snapshot. Foreign, missing, out-of-scope and not-yet-handed-over requests are one 404.
   */
  async detail(sessionActor: ActorContext, id: string, cid: string) {
    const merchant_id = sessionActor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const read = await readTrackingActor(tx, this.rbac, sessionActor, PICKUP_PERMISSION);
      const scopes = await pickupScopes(tx, read.actor, read.permissions);
      const request = await readableRequest(tx, merchant_id, id, scopes);
      const handover =
        request &&
        (await tx.pickupHandover.findFirst({
          where: { merchant_id, pickup_request_id: request.id },
          select: { id: true },
        }));
      return handover ? handoverView(tx, merchant_id, handover.id) : null;
    });
    if (!view) notFound();
    return { data: view, meta: { correlation_id: cid } };
  }
}
