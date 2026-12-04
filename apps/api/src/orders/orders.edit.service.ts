import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import {
  activeReference,
  referenceUnavailable,
  resolveCanonical,
} from '../addresses/canonical-address';
import { AddressReferenceStore } from '../addresses/reference-store';
import { auditCorrelationId } from '../audit/audit-correlation';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { editAudit, editedOrder } from './order-edit-audit';
import { editOrderInput, editRefusal, versionConflict, type OrderEdit } from './order-edit-input';
import { isUuid } from './order-input';
import {
  ORDER_CREATE,
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
} from './order-scope';
import { checkOrigin, orderFields } from './orders.create.service';
import { OrdersReadService } from './orders.read.service';

type Tx = Prisma.TransactionClient;

/** FEAT-SRC-01 A3: edit a manual order before shipment, guarded by its version (D24–D28). */
@Injectable()
export class OrdersEditService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(OrdersReadService) private readonly reads: OrdersReadService,
    @Inject(AddressReferenceStore) private readonly reference: AddressReferenceStore
  ) {}

  async edit(actor: ActorContext, id: string, body: unknown, correlationId: string) {
    const edit = editOrderInput(body);
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.sessionId)
      throw new CanonicalApiException(403, 'FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    let saved: string | null;
    try {
      // A reference read still aborted on the last snapshot is the retryable 503 (FEAT-ADR-01 D12.8).
      saved = await inScopeSnapshot(
        this.db,
        (tx) => this.apply(tx, actor, merchant_id, id, edit, correlationId),
        referenceUnavailable
      );
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002')
        throw new CanonicalApiException(
          409,
          'DUPLICATE_ORDER_CODE',
          'Mã đơn đã tồn tại trong cửa hàng',
          false,
          'Dùng mã đơn khác hoặc mở đơn đã có'
        );
      throw error;
    }
    if (saved) return this.reads.detail(actor, saved, correlationId, ORDER_CREATE);
    // D27: foreign, missing, malformed and out-of-scope ids are refused alike, as reads are.
    await this.db.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'ORDER_EDIT_DENIED',
        entity_type: 'Order',
        entity_id: isUuid(id) ? id.toLowerCase() : 'invalid-id',
        new_value: { correlation_id: auditCorrelationId(correlationId) },
      },
    });
    throw new CanonicalApiException(
      HttpStatus.NOT_FOUND,
      'RESOURCE_NOT_FOUND',
      'Không tìm thấy đơn hàng'
    );
  }

  /** One locked authorization snapshot: permission, scopes, state, version, claim, items and audit. */
  private async apply(
    tx: Tx,
    actor: ActorContext,
    merchant_id: string,
    id: string,
    edit: OrderEdit,
    cid: string
  ): Promise<string | null> {
    const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
    if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(ORDER_CREATE))
      throw new CanonicalApiException(
        403,
        'FORBIDDEN_PERMISSION_REQUIRED',
        'Bạn không có quyền sửa đơn hàng'
      );
    const order =
      isUuid(id) &&
      (await tx.order.findFirst({
        where: { id: id.toLowerCase(), merchant_id },
        include: { items: { where: { merchant_id }, orderBy: { line_no: 'asc' } } },
      }));
    if (!order) return null;
    const scopes = await orderScopes(tx, actorSnapshot, permSet);
    const origin = await orderOrigin(tx, merchant_id, order);
    if (!orderInScope(scopes, origin)) return null;
    // Readable is not writable: tenant-wide search never grants a write (D5).
    if (!orderInScope({ ...scopes, tenantWide: false }, origin))
      throw new CanonicalApiException(403, 'SCOPE_FORBIDDEN', 'Bạn không được sửa đơn của kho này');
    const where = { order_id: order.id, merchant_id };
    const refusal = editRefusal(
      order,
      edit.version,
      await tx.shipment.count({ where }),
      (await tx.shipmentDraft.findMany({ where, select: { status: true } })).map((d) => d.status)
    );
    if (refusal) throw refusal;
    const { input, acknowledged } = edit;
    await checkOrigin(tx, merchant_id, input, scopes, acknowledged);
    const codes = resolveCanonical(
      input.address,
      input.address.canonical ?? null,
      await activeReference(this.reference, tx, 'snapshot'),
      'address.canonical'
    );
    const fields = orderFields(input, codes);
    const version = edit.version + 1;
    const now = new Date();
    // The claim: only the row still at the version the edit started from moves (D25).
    const claimed = await tx.order.updateMany({
      where: { id: order.id, merchant_id, version: edit.version },
      data: {
        ...fields,
        version,
        updated_by: actor.userId,
        updated_at: now,
        prohibited_goods_ack_by: actor.userId,
        prohibited_goods_ack_at: now,
      },
    });
    if (claimed.count !== 1) throw versionConflict();
    await tx.orderItem.deleteMany({ where });
    await tx.orderItem.createMany({
      data: input.items.map((item) => ({ ...item, order_id: order.id, merchant_id })),
    });
    const audit = editAudit(order, editedOrder(fields, input, version));
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'ORDER_UPDATE',
        entity_type: 'Order',
        entity_id: order.id,
        old_value: redactSensitiveData(audit.before) as Prisma.InputJsonObject,
        new_value: redactSensitiveData({
          correlation_id: auditCorrelationId(cid),
          ...audit.after,
          changed: audit.changed,
          prohibited_goods_acknowledged: true,
          prohibited_goods_ack_at: now.toISOString(),
        }) as Prisma.InputJsonObject,
      },
    });
    return order.id;
  }
}
