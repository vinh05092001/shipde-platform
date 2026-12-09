import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, ShipmentBulkCreateJob as JobRecord } from '@prisma/client';
import { isUuid } from '../orders/order-input';
import { inScopeSnapshot } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorize } from '../shipment-drafts/shipment-draft-access';
import { draftKey } from '../shipment-drafts/shipment-draft-input';
import { conflict, isUniqueViolation } from './shipment-create-audit';
import { jobNotFound, jobView, resumable } from './shipment-bulk-create-job-view';
import {
  BULK_CREATE_CONCURRENCY,
  BULK_JOB_MAX_ROWS,
  bulkCreateInput,
  inPool,
  jobRowKey,
  rowsHash,
  type BulkRowInput,
} from './shipment-bulk-create-policy';
import { ShipmentBulkCreateService } from './shipment-bulk-create.service';
import { requireCapability } from '../auth/capability-gate';

type Tx = Prisma.TransactionClient;

/**
 * FEAT-SHP-03 A2: a bulk create of up to 100 rows run in the background. The job is the idempotency
 * record, its runner lease and the stored per-row report; each row is still the FEAT-SHP-02 command
 * run through the A1 row runner under a key derived from the job id, so a resumed job replays a row's
 * command instead of booking it again (D9, D12).
 */
@Injectable()
export class ShipmentBulkCreateJobService {
  private readonly runs = new Set<Promise<void>>();

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService,
    @Inject(ShipmentBulkCreateService) private readonly bulk: ShipmentBulkCreateService
  ) {}

  async start(actor: ActorContext, body: unknown, key: unknown, cid: string) {
    const idempotency_key = draftKey(key);
    const rows = bulkCreateInput(body, BULK_JOB_MAX_ROWS);
    const request_hash = rowsHash(rows);
    let claimed: { id: string; runner: string | null } | undefined;
    for (let attempt = 1; !claimed; attempt++) {
      try {
        claimed = await inScopeSnapshot(this.db, (tx) =>
          this.claim(tx, actor, rows.length, idempotency_key, request_hash, cid)
        );
      } catch (error) {
        // A concurrent request with this key committed first: the next snapshot replays it.
        if (!isUniqueViolation(error) || attempt >= 2) throw error;
      }
    }
    const { id, runner } = claimed;
    if (runner) this.launch(actor, id, runner, rows, cid);
    const data = await inScopeSnapshot(this.db, (tx) => this.read(tx, actor, id));
    return { data, meta: { correlation_id: cid } };
  }

  /** Progress and stored report; only the job's creator in the session shop sees it (D11). */
  async get(actor: ActorContext, id: string, cid: string) {
    if (!isUuid(id)) jobNotFound();
    const data = await inScopeSnapshot(this.db, async (tx) => {
      await authorize(this.rbac, tx, actor);
      return this.read(tx, actor, id.toLowerCase());
    });
    return { data, meta: { correlation_id: cid } };
  }

  /** Resolves once every run started by this process has stopped (tests). */
  async idle() {
    while (this.runs.size) await Promise.allSettled([...this.runs]);
  }

  private async read(tx: Tx, actor: ActorContext, id: string) {
    const where = { id, merchant_id: actor.merchantId, created_by: actor.userId };
    const job = await tx.shipmentBulkCreateJob.findFirst({ where });
    if (!job) jobNotFound();
    const rows = await tx.shipmentBulkCreateJobRow.findMany({
      where: { job_id: id, merchant_id: actor.merchantId },
      select: { row_index: true, result: true },
      orderBy: { row_index: 'asc' },
    });
    return jobView(job, rows);
  }

  /**
   * Permission first, then the key. A new key creates the job with this request as its runner. The
   * same key, rows and creator return the job, taking the run over when it may resume (D12); other
   * rows or another user are IDEMPOTENCY_CONFLICT.
   */
  private async claim(
    tx: Tx,
    actor: ActorContext,
    row_count: number,
    idempotency_key: string,
    request_hash: string,
    cid: string
  ): Promise<{ id: string; runner: string | null }> {
    const merchant_id = actor.merchantId;
    await authorize(this.rbac, tx, actor);
    // FEAT-ADM-06 D4: creating shipments in bulk needs BULK_IMPORT; a single create never does.
    await requireCapability(tx, merchant_id, 'BULK_IMPORT', actor);
    const prior = await tx.shipmentBulkCreateJob.findFirst({
      where: { merchant_id, idempotency_key },
    });
    if (prior && (prior.request_hash !== request_hash || prior.created_by !== actor.userId))
      conflict(
        'IDEMPOTENCY_CONFLICT',
        'Khóa đã được dùng cho yêu cầu khác',
        'USE_NEW_IDEMPOTENCY_KEY'
      );
    if (prior) return { id: prior.id, runner: await this.takeOver(tx, actor, prior, cid) };
    const runner = randomUUID();
    const job = await tx.shipmentBulkCreateJob.create({
      data: {
        id: randomUUID(),
        merchant_id,
        idempotency_key,
        request_hash,
        row_count,
        status: 'RUNNING',
        runner_id: runner,
        heartbeat_at: new Date(),
        created_by: actor.userId,
      },
    });
    await this.audit(tx, actor, 'SHIPMENT_BULK_CREATE_JOB_REQUESTED', job.id, cid, { row_count });
    return { id: job.id, runner };
  }

  /** A new runner id when this request takes the run over, null when the job is left as it is. */
  private async takeOver(tx: Tx, actor: ActorContext, job: JobRecord, cid: string) {
    const merchant_id = actor.merchantId;
    const unconfirmed =
      job.status === 'COMPLETED' &&
      (await tx.shipmentBulkCreateJobRow.count({
        where: { job_id: job.id, merchant_id, outcome: 'NOT_CONFIRMED' },
      })) > 0;
    if (!resumable(job, unconfirmed, Date.now())) return null;
    const runner = randomUUID();
    const { count } = await tx.shipmentBulkCreateJob.updateMany({
      where: { id: job.id, merchant_id, runner_id: job.runner_id },
      data: { status: 'RUNNING', runner_id: runner, heartbeat_at: new Date(), completed_at: null },
    });
    if (count !== 1) return null;
    await this.audit(tx, actor, 'SHIPMENT_BULK_CREATE_JOB_RESUMED', job.id, cid, {});
    return runner;
  }

  private audit(
    tx: Tx,
    actor: ActorContext,
    action: string,
    id: string,
    cid: string,
    extra: object
  ) {
    return tx.auditLog.create({
      data: {
        merchant_id: actor.merchantId,
        user_id: actor.userId,
        actor: actor.userId,
        action,
        entity_type: 'ShipmentBulkCreateJob',
        entity_id: id,
        new_value: { ...extra, ...(isUuid(cid) && { correlation_id: cid.toLowerCase() }) },
      },
    });
  }

  private launch(
    actor: ActorContext,
    id: string,
    runner: string,
    rows: BulkRowInput[],
    cid: string
  ) {
    const run = this.run(actor, id, runner, rows, cid)
      .catch((error: unknown) => this.bulk.log(error, cid, 'Shipment bulk create job stopped'))
      .finally(() => this.runs.delete(run));
    this.runs.add(run);
  }

  /**
   * Runs every row without a confirmed answer, stores each answer as it comes and beats the lease.
   * The job is COMPLETED only when every row has an answer and this runner still owns it (D12).
   */
  private async run(
    actor: ActorContext,
    job_id: string,
    runner: string,
    rows: BulkRowInput[],
    cid: string
  ) {
    const merchant_id = actor.merchantId;
    const answered = await this.db.shipmentBulkCreateJobRow.findMany({
      where: { job_id, merchant_id, outcome: { not: 'NOT_CONFIRMED' } },
      select: { row_index: true },
    });
    const done = new Set(answered.map((r) => r.row_index));
    const todo = rows.map((_, i) => i).filter((i) => !done.has(i));
    let owned = true;
    await inPool(todo, BULK_CREATE_CONCURRENCY, async (i) => {
      if (!owned) return;
      const result = await this.bulk.row(actor, jobRowKey(job_id, i), rows[i], i, cid);
      const data = {
        draft_id: result.draft_id,
        outcome: result.outcome,
        result: result as unknown as Prisma.InputJsonValue,
        updated_at: new Date(),
      };
      await this.db.shipmentBulkCreateJobRow.upsert({
        where: { job_id_row_index: { job_id, row_index: i } },
        create: { job_id, row_index: i, merchant_id, ...data },
        update: data,
      });
      owned = await this.beat(merchant_id, job_id, runner, 'RUNNING');
    });
    if (owned) await this.beat(merchant_id, job_id, runner, 'COMPLETED');
  }

  /** Moves the lease (or completes the job) only while this runner owns it; false once it lost it. */
  private async beat(merchant_id: string, id: string, runner: string, status: string) {
    const now = new Date();
    const { count } = await this.db.shipmentBulkCreateJob.updateMany({
      where: { id, merchant_id, runner_id: runner, status: 'RUNNING' },
      data: { status, heartbeat_at: now, ...(status === 'COMPLETED' && { completed_at: now }) },
    });
    return count === 1;
  }
}
