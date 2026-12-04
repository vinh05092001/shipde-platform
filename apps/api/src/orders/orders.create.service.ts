import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { redactSensitiveData } from '@shipde/config';
import { CanonicalApiException, type CanonicalFieldError } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  ACK_REQUIRED_ERROR,
  createKey,
  createOrderInput,
  orderFieldErrors,
  type ManualOrderInput,
} from './order-input';
import {
  ORDER_CREATE,
  inScopeSnapshot,
  orderScopes,
  orderWritable,
  type OrderScopes,
} from './order-scope';
import { OrdersReadService } from './orders.read.service';
import { auditCorrelationId } from '../audit/audit-correlation';

type Keyed = { merchant_id: string; create_idempotency_key: string; create_request_hash: string };

function forbidden(code: string, message: string): never {
  throw new CanonicalApiException(403, code, message);
}

const WAREHOUSE_GONE = 'Kho gửi không tồn tại hoặc đã ngừng hoạt động';
const BRANCH_GONE = 'Chi nhánh không tồn tại hoặc đã ngừng hoạt động';

/**
 * Sender warehouse and optional branch must be active rows of this shop and inside the actor's write
 * scope. Both missing rows are reported together with a missing acknowledgement (FEAT-SRC-03 D10), as
 * validate reports them; a resolved origin outside the write scope is 403 before anything else.
 */
async function checkOrigin(
  tx: Prisma.TransactionClient,
  merchant_id: string,
  input: ManualOrderInput,
  scopes: OrderScopes,
  acknowledged: boolean
) {
  const warehouse = await tx.warehouse.findFirst({
    where: { id: input.warehouse_id, merchant_id, status: 'active' },
    select: { id: true },
  });
  const branch =
    input.branch_id &&
    (await tx.branch.findFirst({
      where: { id: input.branch_id, merchant_id, status: 'ACTIVE' },
      select: { id: true },
    }));
  const fields: CanonicalFieldError[] = [];
  if (!warehouse)
    fields.push({ field: 'warehouse_id', code: 'NOT_FOUND', message: WAREHOUSE_GONE });
  if (input.branch_id && !branch)
    fields.push({ field: 'branch_id', code: 'NOT_FOUND', message: BRANCH_GONE });
  // Scope is decided on the resolved rows' ids, never by comparing the request value with grant codes.
  if (
    warehouse &&
    !fields.length &&
    !orderWritable(scopes, { branch_id: branch ? branch.id : null, warehouse_id: warehouse.id })
  )
    forbidden('SCOPE_FORBIDDEN', 'Bạn không được tạo đơn cho kho hoặc chi nhánh này');
  if (!acknowledged) fields.push({ ...ACK_REQUIRED_ERROR });
  if (fields.length) throw orderFieldErrors(fields);
}

/** The order row for a parsed input. FEAT-SRC-02 ingestion passes its OMS source in lowercase. */
export function orderData(
  input: ManualOrderInput,
  merchant_id: string,
  actor: ActorContext,
  source_type = 'manual'
) {
  const { parcel, address, recipient } = input;
  const hasDims = parcel.length_cm !== null;
  return {
    merchant_id,
    branch_id: input.branch_id,
    warehouse_id: input.warehouse_id,
    source_type,
    order_code: input.source_order_code,
    created_at: new Date(),
    cod_amount: BigInt(input.expected_cod_vnd),
    declared_weight_g: parcel.weight_gram,
    dimensions: hasDims
      ? { length: parcel.length_cm, width: parcel.width_cm, height: parcel.height_cm }
      : Prisma.DbNull,
    item_value: BigInt(parcel.declared_value_vnd),
    recipient_name: recipient.name,
    recipient_phone: recipient.phone,
    recipient_address: address.line1,
    recipient_province: address.province,
    recipient_district: address.district,
    recipient_ward: address.ward,
    fee_payer: input.fee_payer,
    note: input.note,
    created_by: actor.userId,
    items: { create: input.items },
  };
}

@Injectable()
export class OrdersCreateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(OrdersReadService) private readonly reads: OrdersReadService
  ) {}

  async create(actor: ActorContext, body: unknown, key: unknown, correlationId: string) {
    const create_idempotency_key = createKey(key);
    const { input, acknowledged } = createOrderInput(body);
    // Hash the parsed input, so key order or padding outside the address never makes a conflict.
    const create_request_hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.sessionId) forbidden('FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const keyed: Keyed = { merchant_id, create_idempotency_key, create_request_hash };

    // D10: a request without the acknowledgement is refused even when its key and hash match an
    // order already created, so a replay never skips the check (insert reports it with the rest).
    const earlier = acknowledged ? await this.replay(keyed, actor, correlationId) : null;
    if (earlier) return earlier;
    let id: string;
    try {
      id = await this.insert(actor, input, acknowledged, keyed, correlationId);
    } catch (error) {
      if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002')
        throw error;
      // A concurrent request with this key committed first, or the order code is taken.
      const raced = await this.replay(keyed, actor, correlationId);
      if (raced) return raced;
      throw new CanonicalApiException(
        409,
        'DUPLICATE_ORDER_CODE',
        'Mã đơn đã tồn tại trong cửa hàng',
        false,
        'Dùng mã đơn khác hoặc mở đơn đã có'
      );
    }
    return this.reads.detail(actor, id, correlationId, ORDER_CREATE);
  }

  private async replay(keyed: Keyed, actor: ActorContext, correlationId: string) {
    const { merchant_id, create_idempotency_key } = keyed;
    const prior = await this.db.extended.order.findFirst({
      where: { merchant_id, create_idempotency_key },
      select: { id: true, create_request_hash: true },
    });
    if (!prior) return null;
    if (prior.create_request_hash !== keyed.create_request_hash) {
      throw new CanonicalApiException(
        409,
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho một đơn khác',
        false,
        'Tạo khóa mới cho đơn hàng mới'
      );
    }
    return this.reads.detail(actor, prior.id, correlationId, ORDER_CREATE);
  }

  private insert(
    actor: ActorContext,
    input: ManualOrderInput,
    acknowledged: boolean,
    keyed: Keyed,
    cid: string
  ) {
    const { merchant_id } = keyed;
    return inScopeSnapshot(this.db, async (tx: Prisma.TransactionClient) => {
      const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(ORDER_CREATE))
        forbidden('FORBIDDEN_PERMISSION_REQUIRED', 'Bạn không có quyền tạo đơn hàng');
      const scopes = await orderScopes(tx, actorSnapshot, permSet);
      await checkOrigin(tx, merchant_id, input, scopes, acknowledged);
      // FEAT-SRC-03 A2: who acknowledged the prohibited-goods declaration, and when, is stored on the
      // order itself; checkOrigin has already refused a body without the acknowledgement.
      const acknowledgedAt = new Date();
      const order = await tx.order.create({
        data: {
          ...orderData(input, merchant_id, actor),
          ...keyed,
          prohibited_goods_ack_by: actor.userId,
          prohibited_goods_ack_at: acknowledgedAt,
        },
        select: { id: true },
      });
      // Recipient name, phone and address stay out of the audit trail; only order facts are kept.
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'ORDER_CREATE',
          entity_type: 'Order',
          entity_id: order.id,
          new_value: redactSensitiveData({
            correlation_id: auditCorrelationId(cid),
            source_system: 'MANUAL',
            warehouse_id: input.warehouse_id,
            branch_id: input.branch_id,
            item_count: input.items.length,
            parcel_count: 1,
            expected_cod_vnd: input.expected_cod_vnd,
            declared_value_vnd: input.parcel.declared_value_vnd,
            fee_payer: input.fee_payer,
            prohibited_goods_acknowledged: true,
            prohibited_goods_ack_at: acknowledgedAt.toISOString(),
          }) as Prisma.InputJsonObject,
        },
      });
      return order.id;
    });
  }
}
