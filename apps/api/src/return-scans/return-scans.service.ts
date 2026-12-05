import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import {
  authorize,
  conflict,
  EXPECTED_RETURN_STATUSES,
  notFound,
  receiptView,
  shipmentAccess,
} from './return-scan-access';
import { canonicalReceiptId } from './return-condition-input';
import { keyedScan, scanInput, type KeyedScan, type ScanInput } from './return-scan-input';

type Tx = Prisma.TransactionClient;
const SHIPMENT_FIELDS = {
  id: true,
  order_id: true,
  tracking_code: true,
  carrier_code: true,
  current_status: true,
  branch_id: true,
  warehouse_id: true,
} as const;
const RECEIPT_FIELDS = {
  id: true,
  received_at: true,
  received_by: true,
  device_scanned_at: true,
} as const;

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function alreadyReceived(receipt_id?: string): never {
  return conflict(
    'RETURN_ALREADY_RECEIVED',
    'Bưu kiện hoàn này đã được nhận, không tạo phiếu nhận thứ hai',
    'OPEN_EXISTING_RECEIPT',
    receipt_id ? { receipt_id } : undefined
  );
}

function keyConflict(): never {
  return conflict(
    'IDEMPOTENCY_CONFLICT',
    'Khóa quét đã được dùng cho một vận đơn khác',
    'USE_NEW_IDEMPOTENCY_KEY'
  );
}

@Injectable()
export class ReturnScansService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * Records the receipt of a returned parcel, or replays the receipt this scan key already names
   * (D3). Two scans of one parcel never create two receipts: the second is RETURN_ALREADY_RECEIVED.
   */
  async scan(actor: ActorContext, body: unknown, key: unknown, cid: string) {
    const input = scanInput(body);
    const keyed = keyedScan(key, input);
    for (let attempt = 1; ; attempt++) {
      try {
        return {
          data: await this.receive(actor, input, keyed, cid),
          meta: { correlation_id: cid },
        };
      } catch (error) {
        // A concurrent scan of this parcel or with this key committed after this snapshot began:
        // run once more, so the new snapshot sees it and replays or refuses it (D7).
        if (!isUniqueViolation(error)) throw error;
        if (attempt >= 2) alreadyReceived();
      }
    }
  }

  /**
   * One RepeatableRead snapshot decides the whole scan: permission, ownership and scope of the
   * waybill, then the key, then the parcel's state, then the receipt write and its audit row (D7).
   */
  private receive(actor: ActorContext, input: ScanInput, keyed: KeyedScan, cid: string) {
    const merchant_id = actor.merchantId;
    return inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const shipment = await tx.shipment.findFirst({
        where: { merchant_id, tracking_code: input.waybill },
        select: SHIPMENT_FIELDS,
      });
      const access = shipment ? await shipmentAccess(tx, merchant_id, scopes, shipment) : 'none';
      if (!shipment || access === 'none') notFound();
      if (access !== 'write')
        throw new CanonicalApiException(
          403,
          'SCOPE_FORBIDDEN',
          'Bạn không được nhận hàng hoàn của kho hoặc chi nhánh này'
        );
      const prior = await tx.returnRecord.findFirst({
        where: { merchant_id, receipt_idempotency_key: keyed.receipt_idempotency_key },
        select: { id: true, shipment_id: true, receipt_request_hash: true },
      });
      if (
        prior &&
        (prior.receipt_request_hash !== keyed.receipt_request_hash ||
          prior.shipment_id !== shipment.id)
      )
        keyConflict();
      if (prior) return receiptView(shipment, await this.record(tx, merchant_id, prior.id));
      const existing = await tx.returnRecord.findFirst({
        where: { merchant_id, shipment_id: shipment.id },
        select: { id: true, received_at: true },
      });
      if (existing?.received_at) alreadyReceived(existing.id);
      if (!EXPECTED_RETURN_STATUSES.includes(shipment.current_status))
        conflict(
          'RETURN_NOT_EXPECTED',
          'Vận đơn này không ở trạng thái đang hoàn',
          'CHECK_WAYBILL'
        );
      const receipt = {
        ...keyed,
        received_at: new Date(),
        received_by: actor.userId,
        // The device's own reading, kept beside the server time of record, never instead of it (D9).
        device_scanned_at: input.device_scanned_at ? new Date(input.device_scanned_at) : null,
      };
      let id: string;
      if (existing) {
        // The claim: only a still-unreceived record moves, so one of two concurrent scans wins.
        const claimed = await tx.returnRecord.updateMany({
          where: { id: existing.id, merchant_id, received_at: null },
          data: receipt,
        });
        if (claimed.count !== 1) alreadyReceived(existing.id);
        id = existing.id;
      } else {
        const created = await tx.returnRecord.create({
          data: {
            merchant_id,
            shipment_id: shipment.id,
            tracking_code: shipment.tracking_code,
            ...receipt,
          },
          select: { id: true },
        });
        id = created.id;
      }
      await tx.auditLog.create({
        data: {
          merchant_id,
          user_id: actor.userId,
          actor: actor.userId,
          action: 'RETURN_SCAN_RECEIVE',
          entity_type: 'ReturnRecord',
          entity_id: id,
          // Ids only; a client correlation id is kept only when it is a UUID (D8).
          new_value: { shipment_id: shipment.id, ...(isUuid(cid) && { correlation_id: cid }) },
        },
      });
      return receiptView(shipment, await this.record(tx, merchant_id, id));
    });
  }

  /**
   * D10: one receipt of the session shop by id. Reading follows the order read rule, so tenant-wide
   * search may read; another shop's, unknown, malformed, unscanned or out-of-scope ids are one 404.
   */
  async read(actor: ActorContext, rawReceiptId: string, cid: string) {
    const merchant_id = actor.merchantId;
    const id = canonicalReceiptId(rawReceiptId);
    const data = await inScopeSnapshot(this.db, async (tx: Tx) => {
      const scopes = await authorize(this.rbac, tx, actor);
      const row = isUuid(id)
        ? await tx.returnRecord.findFirst({
            where: { id, merchant_id, received_at: { not: null } },
            select: { ...RECEIPT_FIELDS, shipment: { select: SHIPMENT_FIELDS } },
          })
        : null;
      const access = row ? await shipmentAccess(tx, merchant_id, scopes, row.shipment) : 'none';
      if (!row || access === 'none') notFound();
      return receiptView(row.shipment, row);
    });
    return { data, meta: { correlation_id: cid } };
  }

  private async record(tx: Tx, merchant_id: string, id: string) {
    const row = await tx.returnRecord.findFirst({
      where: { id, merchant_id },
      select: RECEIPT_FIELDS,
    });
    if (!row) throw new Error('return receipt missing');
    return row;
  }
}
