import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorize, conflict, notFound, shipmentAccess } from './return-scan-access';
import {
  canonicalReceiptId,
  checklistView,
  conditionInput,
  issuesOf,
  keyedCondition,
  quantityResult,
  type ConditionInput,
  type KeyedCondition,
} from './return-condition-input';

type Tx = Prisma.TransactionClient;
const CHECK_FIELDS = {
  id: true,
  return_record_id: true,
  package_state: true,
  seal_state: true,
  item_state: true,
  received_quantity: true,
  expected_quantity: true,
  damage_state: true,
  outcome: true,
  checked_at: true,
  checked_by: true,
  request_hash: true,
} as const;

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function alreadyRecorded(check_id?: string): never {
  return conflict(
    'CONDITION_ALREADY_RECORDED',
    'Phiếu nhận này đã có kết quả kiểm tra tình trạng, không ghi lần thứ hai',
    'OPEN_EXISTING_CHECKLIST',
    check_id ? { check_id } : undefined
  );
}

@Injectable()
export class ReturnConditionsService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Records the condition checklist of a scanned return, or replays the checklist this key already
   * names (D4). A receipt has at most one checklist: a second one is CONDITION_ALREADY_RECORDED.
   * `nonInteger` is the body reader's non-integer literal field, raised here after the guards (D2).
   */
  async record(
    actor: ActorContext,
    rawReceiptId: string,
    body: unknown,
    key: unknown,
    cid: string,
    nonInteger: string | null = null
  ) {
    // One spelling of the receipt id for the lookup, the hash and the comparison (D4).
    const receiptId = canonicalReceiptId(rawReceiptId);
    const input = conditionInput(body, nonInteger);
    const keyed = keyedCondition(key, receiptId, input);
    for (let attempt = 1; ; attempt++) {
      try {
        return {
          data: await this.check(actor, receiptId, input, keyed, cid),
          meta: { correlation_id: cid },
        };
      } catch (error) {
        // A concurrent checklist of this receipt or with this key committed after this snapshot
        // began: run once more, so the new snapshot replays or refuses it (D6).
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2) alreadyRecorded();
      }
    }
  }

  /** One RepeatableRead snapshot: permission, receipt, scope, key, prior checklist, write, audit. */
  private check(
    actor: ActorContext,
    receiptId: string,
    input: ConditionInput,
    keyed: KeyedCondition,
    cid: string
  ) {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      // D5: only a scanned receipt of the session shop can be checked; anything else is one 404.
      const record = isUuid(receiptId)
        ? await tx.returnRecord.findFirst({
            where: { id: receiptId, merchant_id, received_at: { not: null } },
            select: {
              id: true,
              shipment: {
                select: {
                  id: true,
                  order_id: true,
                  tracking_code: true,
                  branch_id: true,
                  warehouse_id: true,
                },
              },
            },
          })
        : null;
      const access = record
        ? await shipmentAccess(tx, merchant_id, scopes, record.shipment)
        : 'none';
      if (!record || access === 'none') notFound();
      if (access !== 'write')
        throw new CanonicalApiException(
          403,
          'SCOPE_FORBIDDEN',
          'Bạn không được kiểm tra hàng hoàn của kho hoặc chi nhánh này'
        );
      const shipment = record.shipment;
      const receipt = { shipment_id: shipment.id, waybill: shipment.tracking_code };
      const prior = await tx.returnConditionCheck.findFirst({
        where: { merchant_id, idempotency_key: keyed.idempotency_key },
        select: CHECK_FIELDS,
      });
      if (
        prior &&
        (prior.request_hash !== keyed.request_hash || prior.return_record_id !== record.id)
      )
        conflict(
          'IDEMPOTENCY_CONFLICT',
          'Khóa kiểm tra đã được dùng cho một phiếu kiểm tra khác',
          'USE_NEW_IDEMPOTENCY_KEY'
        );
      if (prior) return checklistView(prior, receipt);
      const existing = await tx.returnConditionCheck.findFirst({
        where: { merchant_id, return_record_id: record.id },
        select: { id: true },
      });
      if (existing) alreadyRecorded(existing.id);
      const expected = await this.expectedQuantity(tx, merchant_id, shipment.order_id);
      const outcome = issuesOf(input, quantityResult(input.received_quantity, expected)).length
        ? 'ISSUE'
        : 'OK';
      const created = await tx.returnConditionCheck.create({
        data: {
          merchant_id,
          return_record_id: record.id,
          package_state: input.package,
          seal_state: input.seal,
          item_state: input.item,
          received_quantity: input.received_quantity,
          expected_quantity: expected,
          damage_state: input.damage,
          outcome,
          checked_at: new Date(),
          checked_by: actor.userId,
          ...keyed,
        },
        select: CHECK_FIELDS,
      });
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'RETURN_CONDITION_RECORD',
          entity_type: 'ReturnConditionCheck',
          entity_id: created.id,
          // Ids and the closed outcome only; a client correlation id only when it is a UUID (D7).
          new_value: {
            return_record_id: record.id,
            outcome,
            ...(isUuid(cid) && { correlation_id: cid }),
          },
        },
      });
      return checklistView(created, receipt);
    });
  }

  /**
   * D3: the goods expected back are the order's item count, known only when this order shipped as
   * one parcel; a split order or an order without items leaves the expectation unknown (null).
   */
  private async expectedQuantity(tx: Tx, merchant_id: string, order_id: string) {
    const parcels = await tx.shipment.count({ where: { merchant_id, order_id } });
    if (parcels !== 1) return null;
    const items = await tx.orderItem.aggregate({
      where: { merchant_id, order_id },
      _sum: { quantity: true },
      _count: { _all: true },
    });
    return items._count._all > 0 ? (items._sum.quantity ?? null) : null;
  }
}
