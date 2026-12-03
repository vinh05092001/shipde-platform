import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import {
  inScopeSnapshot,
  orderInScope,
  orderScopes,
  type OrderOrigin,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import {
  assertBookable,
  invalid,
  pickupInput,
  pickupKey,
  pickupWindow,
  requestIdentity,
  type PickupInput,
} from './pickup-request-input';
import {
  authorize,
  PICKUP_PERMISSION,
  pickupView,
  resolveOrigins,
  type ShipmentRow,
} from './pickup-request-access';

export { PICKUP_PERMISSION } from './pickup-request-access';
/** D2: the legacy shipment state that means "created at the carrier, not yet picked up". */
const AWAITING_PICKUP = 'DRAFT';
const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

type Tx = Prisma.TransactionClient;
type Keyed = { merchant_id: string; idempotency_key: string; request_hash: string };

function notFound(): never {
  throw new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'Không tìm thấy vận đơn hoặc yêu cầu');
}

function conflict(
  code: string,
  message: string,
  next_action: string,
  fields?: CanonicalFieldError[]
): never {
  throw new CanonicalApiException(409, code, message, false, next_action, fields);
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/** FEAT-PUP-01 A1: record a pickup request for a batch of shipments, and read it back. */
@Injectable()
export class PickupRequestsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Creates the request, or replays the one this key already names (D7). */
  async create(actor: ActorContext, body: unknown, key: unknown, cid: string) {
    const idempotency_key = pickupKey(key);
    const input = pickupInput(body);
    const request_hash = createHash('sha256').update(requestIdentity(input)).digest('hex');
    const keyed: Keyed = { merchant_id: actor.merchantId, idempotency_key, request_hash };
    for (let attempt = 1; ; attempt++) {
      try {
        const data = await inScopeSnapshot(this.db, (tx) =>
          this.insert(tx, actor, input, keyed, cid)
        );
        return { data, meta: { correlation_id: cid } };
      } catch (error) {
        // A concurrent create with this key or for one of these shipments committed after this
        // snapshot began: run once more, so the new snapshot replays it or reports the conflict.
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2)
          conflict('PICKUP_ALREADY_REQUESTED', 'Vận đơn đã có yêu cầu lấy hàng', 'RELOAD');
      }
    }
  }

  /**
   * One RepeatableRead snapshot decides the create: permission, scope over every shipment, then the
   * key, then grouping, date and eligibility. A replay is authorised exactly like a first create.
   */
  private async insert(tx: Tx, actor: ActorContext, input: PickupInput, keyed: Keyed, cid: string) {
    const { merchant_id } = keyed;
    const scopes = await authorize(this.rbac, tx, actor);
    const rows: ShipmentRow[] = await tx.shipment.findMany({
      where: { merchant_id, id: { in: input.shipment_ids } },
      select: {
        id: true,
        carrier_account_id: true,
        carrier_code: true,
        current_status: true,
        branch_id: true,
        warehouse_id: true,
      },
    });
    if (rows.length !== input.shipment_ids.length) notFound();
    const origins = await resolveOrigins(tx, merchant_id, rows);
    // Read scope first for the whole batch (404 names no shipment), then write scope (D6).
    if (origins.some((origin) => !orderInScope(scopes, origin))) notFound();
    const writable = (o: OrderOrigin) =>
      !!o.warehouse_id && orderInScope({ ...scopes, tenantWide: false }, o);
    if (!origins.every(writable))
      throw new CanonicalApiException(
        403,
        'SCOPE_FORBIDDEN',
        'Bạn không được yêu cầu lấy hàng cho kho hoặc chi nhánh này'
      );
    const prior = await tx.pickupRequest.findFirst({
      where: { merchant_id, idempotency_key: keyed.idempotency_key },
      select: { id: true, request_hash: true },
    });
    if (prior && prior.request_hash !== keyed.request_hash)
      conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    // The hash covers the shipment set just authorised, so a replay shows nothing new.
    if (prior) return pickupView(tx, merchant_id, prior.id);
    const byId = new Map(rows.map((row, i) => [row.id, { row, origin: origins[i] }]));
    const ordered = input.shipment_ids.map((id) => byId.get(id)!);
    const first = ordered[0];
    const warehouse_id = first.origin.warehouse_id!;
    // D4: one carrier account and one pickup warehouse per request.
    if (ordered.some(({ row }) => row.carrier_account_id !== first.row.carrier_account_id))
      invalid([
        {
          field: 'shipment_ids',
          code: 'MIXED_CARRIER_ACCOUNT',
          message: 'Các vận đơn phải cùng một tài khoản hãng',
        },
      ]);
    if (ordered.some(({ origin }) => origin.warehouse_id !== warehouse_id))
      invalid([
        {
          field: 'shipment_ids',
          code: 'MIXED_WAREHOUSE',
          message: 'Các vận đơn phải cùng một kho lấy hàng',
        },
      ]);
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    assertBookable(input, now);
    await this.assertEligible(
      tx,
      merchant_id,
      input.shipment_ids,
      ordered.map(({ row }) => row)
    );
    const created = await tx.pickupRequest.create({
      data: {
        ...keyed,
        carrier_account_id: first.row.carrier_account_id,
        carrier_code: first.row.carrier_code,
        warehouse_id,
        pickup_date: new Date(`${input.pickup_date}T00:00:00Z`),
        shift: input.shift,
        ...pickupWindow(input.pickup_date, input.shift),
        created_by: actor.userId,
      },
      select: { id: true },
    });
    await tx.pickupRequestItem.createMany({
      data: input.shipment_ids.map((shipment_id) => ({
        merchant_id,
        pickup_request_id: created.id,
        shipment_id,
      })),
    });
    // Ids and counts only; a correlation id is kept only in the server's own UUID form.
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'PICKUP_REQUEST_CREATE',
        entity_type: 'PickupRequest',
        entity_id: created.id,
        new_value: {
          ...(UUID.test(cid) && { correlation_id: cid }),
          carrier_account_id: first.row.carrier_account_id,
          warehouse_id,
          pickup_date: input.pickup_date,
          shift: input.shift,
          shipment_count: input.shipment_ids.length,
        },
      },
    });
    return pickupView(tx, merchant_id, created.id);
  }

  /** D2, D5: every shipment awaits pickup and is in no open request; all failures are listed. */
  private async assertEligible(tx: Tx, merchant_id: string, ids: string[], rows: ShipmentRow[]) {
    const open = await tx.pickupRequestItem.findMany({
      where: { merchant_id, shipment_id: { in: ids }, released_at: null },
      select: { shipment_id: true },
    });
    const taken = new Set(open.map((item) => item.shipment_id));
    const fields: CanonicalFieldError[] = [];
    rows.forEach((row, i) => {
      const field = `shipment_ids[${i}]`;
      if (taken.has(row.id))
        fields.push({
          field,
          code: 'ALREADY_REQUESTED',
          message: 'Vận đơn đã có yêu cầu lấy hàng',
        });
      else if (row.current_status !== AWAITING_PICKUP)
        fields.push({
          field,
          code: 'NOT_AWAITING_PICKUP',
          message: 'Vận đơn không còn chờ lấy hàng',
        });
    });
    if (fields.length)
      conflict('PICKUP_NOT_ALLOWED', 'Có vận đơn không thể yêu cầu lấy hàng', 'FIX_FIELDS', fields);
  }

  /**
   * Reads one request. Read-only: session, user and permissions are ordinary reads in the snapshot
   * (D6). Visible when the pickup warehouse is in the actor's read scope; else the same 404.
   */
  async detail(sessionActor: ActorContext, id: string, cid: string) {
    const merchant_id = sessionActor.merchantId;
    const view = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const { actor, permissions } = await readTrackingActor(
        tx,
        this.rbac,
        sessionActor,
        PICKUP_PERMISSION
      );
      const request =
        isUuid(id) &&
        (await tx.pickupRequest.findFirst({
          where: { id: id.toLowerCase(), merchant_id },
          select: { id: true, warehouse_id: true },
        }));
      if (!request) return null;
      const scopes = await orderScopes(tx, actor, permissions);
      if (!orderInScope(scopes, { branch_id: null, warehouse_id: request.warehouse_id }))
        return null;
      return pickupView(tx, merchant_id, request.id);
    });
    if (!view) notFound();
    return { data: view, meta: { correlation_id: cid } };
  }
}
