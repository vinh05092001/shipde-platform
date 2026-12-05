import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { OrderIngestionResult, OrderIngestionRow } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { parseFileIngestBatch } from './ingest-file-input';
import { storeOutcomes } from './ingest-history';
import {
  MAPPING_VERSION,
  isValidRow,
  parseIngestBatch,
  type IngestBatch,
  type ValidRow,
} from './ingest-input';
import { decideRow, loadContext, rememberCreated } from './ingest-plan';
import { ORDER_CREATE, inScopeSnapshot, orderScopes } from './order-scope';
import { orderData } from './orders.create.service';

type Run = { actor: ActorContext; merchant_id: string; batch: IngestBatch; batch_id: string };
/** The stored raw file a FILE batch names (A3, D12); its checksum is the revision lineage records. */
type SourceFile = { id: string; sha256: string } | null;

function forbidden(code: string, message: string): never {
  throw new CanonicalApiException(403, code, message);
}

function isUniqueViolation(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

/**
 * FEAT-SRC-02 ingestion of OMS/POS orders. Each row is idempotent per (shop, source system, external
 * order id): the same payload replays its order, another payload conflicts. Rows succeed or fail on
 * their own, and the response says which, so a client never has to guess what a batch did.
 */
@Injectable()
export class OrdersIngestService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  ingest(actor: ActorContext, body: unknown, correlationId: string) {
    return this.process(actor, parseIngestBatch(body), correlationId);
  }

  /** A3: the rows of a stored `SOURCE_ORDER` file, through the same rows, snapshot and keys (D11). */
  ingestFile(actor: ActorContext, body: unknown, correlationId: string) {
    return this.process(actor, parseFileIngestBatch(body), correlationId);
  }

  private async process(actor: ActorContext, batch: IngestBatch, correlationId: string) {
    const merchant_id = actor.merchantId;
    if (!merchant_id || !actor.sessionId) forbidden('FORBIDDEN', 'Cần phiên làm việc của cửa hàng');
    const run: Run = { actor, merchant_id, batch, batch_id: randomUUID() };
    let rows: OrderIngestionRow[];
    try {
      rows = await this.run(run);
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      // A concurrent batch committed one of these external ids or codes first. The whole batch rolled
      // back; a new snapshot sees that commit and turns the row into a replay or a conflict.
      try {
        rows = await this.run(run);
      } catch (again) {
        if (!isUniqueViolation(again)) throw again;
        throw new CanonicalApiException(
          409,
          'INGESTION_CONFLICT',
          'Một lô khác đang nhập cùng đơn hàng',
          true,
          'Gửi lại lô này'
        );
      }
    }
    const count = (outcome: OrderIngestionRow['outcome']) =>
      rows.filter((row) => row.outcome === outcome).length;
    const data: OrderIngestionResult = {
      batch_id: run.batch_id,
      source_system: batch.source_system,
      created: count('CREATED'),
      replayed: count('REPLAYED'),
      rejected: count('REJECTED'),
      rows,
      ...(batch.file && { raw_import_id: batch.file.raw_source_file_id ?? undefined }),
    };
    return { data, meta: { correlation_id: correlationId } };
  }

  /**
   * One repeatable-read snapshot holds the permission, the scopes, every row decision and every write,
   * so a revocation or a deactivated warehouse cannot slip between the check and the insert.
   */
  private run({ actor, merchant_id, batch, batch_id }: Run) {
    return inScopeSnapshot(this.db, async (tx: Prisma.TransactionClient) => {
      const { actorSnapshot, permSet } = await this.rbac.lockAndAuthorizeActor(tx, actor, []);
      if (actorSnapshot.role === 'PLATFORM_ADMIN' || !permSet.has(ORDER_CREATE))
        forbidden('FORBIDDEN_PERMISSION_REQUIRED', 'Bạn không có quyền nhập đơn hàng');
      const file = await this.sourceFile(tx, merchant_id, batch);
      const scopes = await orderScopes(tx, actorSnapshot, permSet);
      const valid = batch.rows.filter(isValidRow);
      const ctx = await loadContext(tx, merchant_id, batch.source_system, valid, file?.id);
      const rows: OrderIngestionRow[] = [];
      for (const row of batch.rows) {
        const base = {
          row_no: row.row_no,
          external_order_id: row.external_order_id,
          ...(file && { source_row: row.source_row }),
        };
        if (!isValidRow(row)) {
          rows.push({ ...base, outcome: 'REJECTED', order_id: null, error: row.error });
          continue;
        }
        const decision = decideRow(ctx, scopes, row);
        if (decision.kind === 'reject') {
          rows.push({ ...base, outcome: 'REJECTED', order_id: null, error: decision.error });
          continue;
        }
        if (decision.kind === 'replay') {
          rows.push({ ...base, outcome: 'REPLAYED', order_id: decision.order_id, error: null });
          continue;
        }
        const order = await tx.order.create({
          data: {
            ...orderData(row.input, merchant_id, actor, batch.source_system.toLowerCase()),
            ingestion: { create: this.lineage(batch, batch_id, actor, row, file) },
          },
          select: { id: true },
        });
        rememberCreated(ctx, row, order.id);
        rows.push({ ...base, outcome: 'CREATED', order_id: order.id, error: null });
      }
      await this.audit(tx, { actor, merchant_id, batch, batch_id }, rows, file);
      // B3 (D26): the outcomes are stored in this snapshot, so they commit or roll back with the batch.
      const { source_system, channel } = batch;
      await storeOutcomes(
        tx,
        { batch_id, merchant_id, source_system, channel, ingested_by: actor.userId },
        rows
      );
      return rows;
    });
  }

  /**
   * A FILE batch must name a `SOURCE_ORDER` raw file of this shop, read in the batch snapshot; anything
   * else is one 404 for the request, after the permission checks, with nothing stored (D12, D14). Only
   * the id and checksum are read: never the bytes, the name or the storage path.
   */
  private async sourceFile(tx: Prisma.TransactionClient, merchant_id: string, batch: IngestBatch) {
    if (!batch.file) return null;
    const id = batch.file.raw_source_file_id;
    const where = { id: id ?? '', merchant_id, source_type: 'SOURCE_ORDER' };
    const select = { id: true, sha256: true };
    const file = id === null ? null : await tx.rawSourceFile.findFirst({ where, select });
    if (!file)
      throw new CanonicalApiException(
        404,
        'RAW_IMPORT_NOT_FOUND',
        'Không tìm thấy tệp nguồn đơn hàng'
      );
    return file;
  }

  /** Lineage of one created order; a FILE row adds its file, the file's checksum (revision) and row. */
  private lineage(
    batch: IngestBatch,
    batch_id: string,
    actor: ActorContext,
    row: ValidRow,
    file: SourceFile
  ) {
    return {
      source_system: batch.source_system,
      external_order_id: row.external_order_id,
      payload_hash: row.payload_hash,
      channel: batch.channel,
      mapping_version: MAPPING_VERSION,
      batch_id,
      row_no: row.row_no,
      ingested_by: actor.userId,
      ...(file && {
        raw_source_file_id: file.id,
        raw_source_file_sha256: file.sha256,
        source_row: row.source_row,
      }),
    };
  }

  /** One row per batch with order facts only: counts and ids, never recipient data or payloads. */
  private async audit(
    tx: Prisma.TransactionClient,
    run: Run,
    rows: OrderIngestionRow[],
    file: SourceFile
  ) {
    const created = rows.flatMap((row) => (row.outcome === 'CREATED' && row.order_id) || []);
    await tx.auditLog.create({
      data: {
        merchant_id: run.merchant_id,
        user_id: run.actor.userId,
        actor: run.actor.userId,
        action: 'ORDER_INGEST',
        entity_type: 'OrderIngestionBatch',
        entity_id: run.batch_id,
        // No client correlation id: an OMS may correlate by a recipient phone (D6). The batch id
        // (server-generated) links the audit row to the response instead.
        new_value: {
          source_system: run.batch.source_system,
          channel: run.batch.channel,
          row_count: rows.length,
          created_order_ids: created,
          replayed: rows.filter((row) => row.outcome === 'REPLAYED').length,
          rejected: rows.filter((row) => row.outcome === 'REJECTED').length,
          // The file's id and checksum, never its name: a file name may hold personal data (D15).
          ...(file && { raw_source_file_id: file.id, raw_source_file_sha256: file.sha256 }),
        },
      },
    });
  }
}
