import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import {
  claimExpired,
  claimOrphans,
  closeIntent,
  markPurged,
  objectOwned,
  type ClaimScope,
  type DueAttachment,
  type DueIntent,
} from './retention-claims';

const RUN_INTERVAL_MS = 10 * 60 * 1000;
/** The reason every retention deletion audit row records (BR-COM06-09). */
export const RETENTION_REASON = 'Attachment retention period elapsed';

export type RetentionLimits = { batchSize: number; maxBatches: number };
export type RunOptions = ClaimScope & { limits?: RetentionLimits };
/** Up to 500 attachments and 500 intents per run; a larger backlog drains over later runs. */
export const RETENTION_LIMITS: RetentionLimits = { batchSize: 100, maxBatches: 5 };

export type RetentionRow = {
  id: string;
  kind: 'RETENTION' | 'ORPHAN';
  /** DELETED: object removed and row closed. KEPT: an attachment owns the object, intent closed. */
  outcome: 'DELETED' | 'KEPT' | 'FAILED' | 'SUPERSEDED';
  error_code: 'STORAGE_UNAVAILABLE' | 'DATABASE_ERROR' | null;
};
export type RetentionReport = {
  run_id: string;
  succeeded_ids: string[];
  failed_ids: string[];
  results: RetentionRow[];
};

const row = (
  id: string,
  kind: RetentionRow['kind'],
  outcome: RetentionRow['outcome'],
  error_code: RetentionRow['error_code'] = null
): RetentionRow => ({ id, kind, outcome, error_code });

/**
 * FEAT-COM-06 Slice A4a: retention purge of expired attachments and reconciliation of abandoned or
 * rolled-back upload intents (D-A4.1 to D-A4.5). Every API instance runs it; claims are disjoint
 * (`SKIP LOCKED`) and each settle is fenced by its claim, so an object is never reported deleted
 * by two runs and a row that failed stays claimed until its lease runs out.
 */
@Injectable()
export class AttachmentRetention implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(StorageService) private readonly storage: StorageService
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.scheduled(), RUN_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async scheduled(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const report = await this.run();
      if (report.failed_ids.length)
        this.log('warn', 'Attachment retention left rows for the next run', {
          succeeded: report.succeeded_ids.length,
          failed: report.failed_ids.length,
        });
    } catch (error) {
      // Never log the message: a database error can quote row values.
      this.log('error', 'Attachment retention run failed', {
        error: error instanceof Error ? error.constructor.name : 'unknown',
      });
    } finally {
      this.running = false;
    }
  }

  private log(level: 'warn' | 'error', message: string, metadata: Record<string, unknown>) {
    console.error(formatStructuredLog({ level, service: 'api', message, metadata }));
  }

  /**
   * One run: expired attachments first, then upload intents; truthful per-row results. Each batch
   * is claimed and fenced at the database clock of its own claim. `merchantId` narrows the claims
   * to one merchant; only the integration spec passes it, so its fixtures stay its own.
   */
  async run(options: RunOptions = {}): Promise<RetentionReport> {
    const { limits = RETENTION_LIMITS, ...scope } = options;
    const run_id = randomUUID();
    const results: RetentionRow[] = [];
    for (let batch = 0; batch < limits.maxBatches; batch++) {
      const due = await claimExpired(this.db, limits.batchSize, scope);
      for (const item of due) results.push(await this.purge(item, run_id));
      if (due.length < limits.batchSize) break;
    }
    for (let batch = 0; batch < limits.maxBatches; batch++) {
      const due = await claimOrphans(this.db, limits.batchSize, scope);
      for (const item of due) results.push(await this.reconcile(item));
      if (due.length < limits.batchSize) break;
    }
    return {
      run_id,
      succeeded_ids: results
        .filter((r) => r.outcome === 'DELETED' || r.outcome === 'KEPT')
        .map((r) => r.id),
      failed_ids: results.filter((r) => r.outcome === 'FAILED').map((r) => r.id),
      results,
    };
  }

  private remove(item: { storage_bucket: string; storage_key: string }) {
    return this.storage.discardObject(`s3://${item.storage_bucket}/${item.storage_key}`);
  }

  /**
   * Object first, then the row and its audit in one transaction. A failed delete leaves the row
   * PURGING (hidden, retried after the lease); a failed commit after the delete is retried too, and
   * deleting a missing object succeeds, so the retry settles it.
   */
  private async purge(item: DueAttachment, run_id: string) {
    if (!(await this.remove(item)))
      return row(item.id, 'RETENTION', 'FAILED', 'STORAGE_UNAVAILABLE');
    try {
      const settled = await this.db.$transaction(async (tx: Prisma.TransactionClient) => {
        if ((await markPurged(tx, item)) !== 1) return false;
        // A stale manual claim can be recovered even before expiry. Preserve the confirmation's
        // actor, masked IP and correlation, all written atomically with that original claim.
        const confirmed =
          item.reclaimed &&
          (await tx.auditLog.findFirst({
            where: {
              merchant_id: item.merchant_id,
              entity_type: 'ATTACHMENT',
              entity_id: item.id,
              action: 'ATTACHMENT_DELETE_CONFIRMED',
            },
            select: { user_id: true, actor: true, ip_address: true, reason: true, new_value: true },
          }));
        await tx.auditLog.create({
          data: {
            merchant_id: item.merchant_id,
            action: 'ATTACHMENT_DELETED',
            entity_type: 'ATTACHMENT',
            entity_id: item.id,
            ...(confirmed
              ? {
                  ...confirmed,
                  new_value: { ...(confirmed.new_value as Prisma.JsonObject), run_id },
                }
              : {
                  user_id: null,
                  actor: 'SYSTEM',
                  reason: RETENTION_REASON,
                  new_value: {
                    status: 'DELETED',
                    cause: 'RETENTION_EXPIRED',
                    expires_at: new Date(item.expires_at).toISOString(),
                    run_id,
                  },
                }),
          },
        });
        return true;
      });
      return row(item.id, 'RETENTION', settled ? 'DELETED' : 'SUPERSEDED');
    } catch {
      return row(item.id, 'RETENTION', 'FAILED', 'DATABASE_ERROR');
    }
  }

  /** Keeps an object an attachment still references; otherwise deletes it and closes the intent. */
  private async reconcile(item: DueIntent) {
    try {
      const owned = await objectOwned(this.db, item);
      if (!owned && !(await this.remove(item)))
        return row(item.id, 'ORPHAN', 'FAILED', 'STORAGE_UNAVAILABLE');
      if ((await closeIntent(this.db, item)) !== 1) return row(item.id, 'ORPHAN', 'SUPERSEDED');
      return row(item.id, 'ORPHAN', owned ? 'KEPT' : 'DELETED');
    } catch {
      return row(item.id, 'ORPHAN', 'FAILED', 'DATABASE_ERROR');
    }
  }
}
