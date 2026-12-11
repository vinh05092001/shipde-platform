import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { ExceptionDetection } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { INACTIVITY_DAYS } from '../session/session.service';
import { EVENT_ORDER } from '../tracking/tracking-view';
import { isFailedDelivery } from '../tracking-poll/version-mapping';
import { detect } from './detection-rules';

/** RBAC matrix "Track/view exceptions"; no new permission (D5). */
export const DETECT_PERMISSION = 'shipment:track_exceptions';

const DAY_MS = 24 * 3600 * 1000;
const CASE_SELECT = {
  id: true,
  exception_type: true,
  status: true,
  deadline_at: true,
  created_at: true,
  branch_id: true,
  warehouse_id: true,
} as const;

function sessionInvalid(): never {
  throw new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc không hợp lệ',
    false,
    'LOGIN'
  );
}

/** FEAT-EXC-01 A1: evaluate one shipment and open its exception case when a rule fires. */
@Injectable()
export class DetectionService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async detect(actor: ActorContext, id: string) {
    // D6: one RepeatableRead snapshot (scope rows resolve together); a write conflict with a
    // concurrent run aborts it and inScopeSnapshot retries, which then finds the committed case.
    const outcome = await inScopeSnapshot(this.db, (tx) => this.run(tx, actor, id));
    if (outcome) return outcome;
    // Foreign, missing, out-of-scope and malformed ids are refused alike, naming no foreign row.
    await this.db.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'EXCEPTION_DETECTION_DENIED',
        entity_type: 'Shipment',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy vận đơn'
    );
  }

  private async run(tx: Prisma.TransactionClient, sessionActor: ActorContext, id: string) {
    // D5: a write, so the actor, role and permissions are locked and re-read before the id is used.
    const { actorSnapshot: actor, permSet } = await this.rbac.lockAndAuthorizeActor(
      tx,
      sessionActor,
      [DETECT_PERMISSION]
    );
    const merchant_id = actor.merchantId;
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const live =
      actor.sessionId &&
      (await tx.deviceSession.findFirst({
        where: {
          id: actor.sessionId,
          user_id: actor.userId,
          merchant_id,
          status: 'ACTIVE',
          is_revoked: false,
          revoked_at: null,
          expires_at: { gt: now },
          last_active_at: { gt: new Date(now.getTime() - INACTIVITY_DAYS * DAY_MS) },
        },
        select: { id: true },
      }));
    if (!live) return sessionInvalid();
    if (!merchant_id || !isUuid(id)) return null;
    const shipment_id = id.toLowerCase();
    // Serializes detection runs per shipment; the tenant is part of the lock's own condition.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM shipments WHERE id = ${shipment_id}::uuid AND merchant_id = ${merchant_id}::uuid
      FOR UPDATE`;
    if (locked.length !== 1) return null;
    const shipment = await tx.shipment.findFirstOrThrow({
      where: { id: shipment_id, merchant_id },
      select: {
        id: true,
        tracking_code: true,
        branch_id: true,
        warehouse_id: true,
        carrier_code: true,
      },
    });
    // D6: tenant-wide search widens reads only; this write needs the shipment's own grants.
    const scopes = await orderScopes(tx, actor, permSet);
    const unscoped = scopes.branches.all && scopes.warehouses.all;
    // The same rule decides the shipment and any case returned: each row's own branch/warehouse.
    const allowed = async (row: OrderOrigin) =>
      unscoped ||
      orderInScope({ ...scopes, tenantWide: false }, await orderOrigin(tx, merchant_id, row));
    if (!(await allowed(shipment))) return null;
    const latest = await tx.shipmentEvent.findFirst({
      where: { shipment_id, shipment: { merchant_id } },
      orderBy: EVENT_ORDER,
      select: { normalized_status: true, raw_status: true, occurred_at: true },
    });
    const found = detect(
      latest ?? undefined,
      now,
      await isFailedDelivery(tx, shipment.carrier_code, latest)
    );
    const result: ExceptionDetection = {
      shipment_id,
      basis_status: latest?.normalized_status ?? null,
      basis_occurred_at: latest?.occurred_at.toISOString() ?? null,
      case: null,
      opened: false,
    };
    if (latest && found) {
      // D4: one case per (shipment, type) ever (BR-31 unique key); an existing case is kept as is.
      const { count } = await tx.exceptionCase.createMany({
        data: [
          {
            merchant_id,
            shipment_id,
            tracking_code: shipment.tracking_code,
            branch_id: shipment.branch_id,
            warehouse_id: shipment.warehouse_id,
            exception_type: found.type,
            deadline_at: found.deadline_at,
            carrier_raw_reason: latest.raw_status,
          },
        ],
        skipDuplicates: true,
      });
      const row = await tx.exceptionCase.findFirstOrThrow({
        where: { shipment_id, exception_type: found.type, merchant_id },
        select: CASE_SELECT,
      });
      // D6: an existing case stored under a branch/warehouse outside the caller's grants is refused
      // like an out-of-scope shipment (audited 404), never returned. Nothing was written (count 0).
      if (!(await allowed(row))) return null;
      if (count === 1)
        await tx.auditLog.create({
          data: {
            merchant_id,
            user_id: actor.userId,
            actor: actor.userId,
            action: 'EXCEPTION_CASE_OPENED',
            entity_type: 'ExceptionCase',
            entity_id: row.id,
            new_value: {
              shipment_id,
              exception_type: row.exception_type,
              deadline_at: row.deadline_at.toISOString(),
            },
          },
        });
      result.opened = count === 1;
      result.case = {
        id: row.id,
        exception_type: row.exception_type,
        status: row.status,
        deadline_at: row.deadline_at.toISOString(),
        created_at: row.created_at.toISOString(),
      };
    }
    return { data: result, evaluated_at: now.toISOString() };
  }
}
