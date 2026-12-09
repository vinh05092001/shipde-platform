import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorize } from '../shipment-drafts/shipment-draft-access';
import { draftKey } from '../shipment-drafts/shipment-draft-input';
import { conflict, isUniqueViolation } from './shipment-create-audit';
import {
  BULK_CREATE_CONCURRENCY,
  bulkCreateInput,
  commandRow,
  failedRow,
  inPool,
  rowError,
  rowKey,
  rowsHash,
  summarize,
  type BulkRowInput,
} from './shipment-bulk-create-policy';
import { ShipmentCreateService } from './shipment-create.service';
import { requireCapability } from '../auth/capability-gate';

type Tx = Prisma.TransactionClient;

/**
 * FEAT-SHP-03 bulk create. The batch is only an idempotency record; each row is sent through the
 * FEAT-SHP-02 create command under a key derived from the batch id, so every row keeps that
 * command's guarantees (claim before call, reconcile before retry, one command per draft) and a
 * replay of the batch replays each row instead of starting it again (D1).
 */
@Injectable()
export class ShipmentBulkCreateService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ShipmentCreateService) private readonly commands: ShipmentCreateService
  ) {}

  async create(actor: ActorContext, body: unknown, key: unknown, cid: string) {
    const idempotency_key = draftKey(key);
    const rows = bulkCreateInput(body);
    const request_hash = rowsHash(rows);
    let batch_id: string | undefined;
    for (let attempt = 1; !batch_id; attempt++) {
      try {
        batch_id = await inScopeSnapshot(this.db, (tx) =>
          this.claim(tx, actor, rows.length, idempotency_key, request_hash, cid)
        );
      } catch (error) {
        // A concurrent request with this key committed first: the next snapshot replays it.
        if (!isUniqueViolation(error) || attempt >= 2) throw error;
      }
    }
    const id = batch_id;
    const results = await inPool(rows, BULK_CREATE_CONCURRENCY, (row, i) =>
      this.row(actor, rowKey(id, i), row, i, cid)
    );
    return {
      data: { batch_id: id, summary: summarize(results), rows: results },
      meta: { correlation_id: cid },
    };
  }

  /**
   * Permission first (the same lock and recheck as a single create), then the key: the same key and
   * rows replay the batch, other rows are IDEMPOTENCY_CONFLICT. Rows are checked one by one later,
   * each in its own command's snapshot.
   */
  private async claim(
    tx: Tx,
    actor: ActorContext,
    row_count: number,
    idempotency_key: string,
    request_hash: string,
    cid: string
  ): Promise<string> {
    const merchant_id = actor.merchantId;
    await authorize(this.rbac, tx, actor);
    // FEAT-ADM-06 D4: creating shipments in bulk needs BULK_IMPORT; a single create never does.
    await requireCapability(tx, merchant_id, 'BULK_IMPORT', actor);
    const prior = await tx.shipmentBulkCreateBatch.findFirst({
      where: { merchant_id, idempotency_key },
    });
    if (prior && prior.request_hash !== request_hash)
      conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    if (prior) return prior.id;
    const batch = await tx.shipmentBulkCreateBatch.create({
      data: {
        id: randomUUID(),
        merchant_id,
        idempotency_key,
        request_hash,
        row_count,
        created_by: actor.userId,
      },
    });
    await tx.auditLog.create({
      data: {
        merchant_id,
        user_id: actor.userId,
        actor: actor.userId,
        action: 'SHIPMENT_BULK_CREATE_REQUESTED',
        entity_type: 'ShipmentBulkCreateBatch',
        entity_id: batch.id,
        new_value: {
          row_count,
          ...(isUuid(cid) && { correlation_id: cid.toLowerCase() }),
        },
      },
    });
    return batch.id;
  }

  /**
   * One row under its command key: its command's state, its refusal, or "not confirmed" when anything
   * else went wrong. The A2 background job runs its rows through this too (D9).
   */
  async row(actor: ActorContext, key: string, row: BulkRowInput, i: number, cid: string) {
    const { draft_id, version, carrier_account_id } = row;
    try {
      const body = { version, carrier_account_id };
      const result = await this.commands.create(actor, draft_id, body, key, cid);
      return commandRow(i, draft_id, result.data);
    } catch (error) {
      if (!rowError(error)) {
        this.log(error, cid);
        return failedRow(i, draft_id, error, null);
      }
      // A refusal is REJECTED only if nothing was ever sent under this row's key (D4).
      const sent = await this.sent(actor.merchantId, key).catch((e: unknown) => {
        this.log(e, cid);
        return null;
      });
      return failedRow(i, draft_id, error, sent);
    }
  }

  /** Whether a FEAT-SHP-02 command already exists under the row's key in the session shop. */
  private async sent(merchant_id: string, idempotency_key: string) {
    const prior = await inScopeSnapshot(this.db, (tx) =>
      tx.shipmentCreateCommand.findFirst({
        where: { merchant_id, idempotency_key },
        select: { id: true },
      })
    );
    return prior !== null;
  }

  /** Only the exception class is logged; a correlation id that is not a UUID is withheld. */
  log(error: unknown, cid: string, message = 'Shipment bulk create row not confirmed') {
    const name = (error as { constructor?: { name?: unknown } } | null)?.constructor?.name;
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message,
        correlationId: isUuid(cid) ? cid : `withheld:${randomUUID()}`,
        metadata: { error: typeof name === 'string' ? name : typeof error },
      })
    );
  }
}
