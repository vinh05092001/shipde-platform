import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { DISCARDED_AT } from './drafts.service';

const PURGE_INTERVAL_MS = 10 * 60 * 1000;

export type DraftPurgeLimits = { batchSize: number; maxBatches: number };
export type DraftPurgeOutcome = { runId: string; cleared: number; batches: number };

/** Up to 5,000 drafts per run; a larger backlog drains over the following runs. */
export const DRAFT_PURGE_LIMITS: DraftPurgeLimits = { batchSize: 500, maxBatches: 10 };
/** The retention reason every purge audit row records (DATA-LIFECYCLE-IMPORTS retention rule). */
export const DRAFT_PURGE_REASON = 'Draft lifetime elapsed';

/**
 * Scheduled purge of expired form drafts (FEAT-COM-08 Slice A2, D7). Each API instance runs it;
 * concurrent runs claim disjoint rows with `FOR UPDATE SKIP LOCKED`, so no row is cleared twice
 * and no run waits on another. A purged draft keeps its row and version as a D4 tombstone.
 */
@Injectable()
export class DraftsPurge implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.scheduled(), PURGE_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  private async scheduled(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.run();
    } catch (error) {
      // Never log the message: a database error can quote row values.
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Form draft purge failed',
          metadata: { error: error instanceof Error ? error.constructor.name : 'unknown' },
        })
      );
    } finally {
      this.running = false;
    }
  }

  /**
   * Clears the fields of drafts whose lifetime ended at or before `now` and ends them at the epoch,
   * in bounded batches inside one transaction with its audit row, so the recorded counts always
   * match the committed purge. Already-ended rows (discarded or purged) are not touched again.
   */
  async run(now = new Date(), limits = DRAFT_PURGE_LIMITS): Promise<DraftPurgeOutcome> {
    const runId = randomUUID();
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      let cleared = 0;
      let batches = 0;
      while (batches < limits.maxBatches) {
        const count = await this.clearBatch(tx, now, limits.batchSize);
        batches += 1;
        cleared += count;
        if (count < limits.batchSize) break;
      }
      // Retention deletion is audited; a run that clears nothing has no outcome to record.
      if (cleared > 0) {
        await tx.auditLog.create({
          data: {
            merchant_id: null,
            actor: 'SYSTEM',
            action: 'FORM_DRAFTS_PURGED',
            entity_type: 'FormDraft',
            entity_id: runId,
            reason: DRAFT_PURGE_REASON,
            // Counts only: draft fields, owners and shops never enter the audit row.
            new_value: { run_id: runId, cleared, batches, batch_size: limits.batchSize },
          },
        });
      }
      return { runId, cleared, batches };
    });
  }

  private clearBatch(tx: Prisma.TransactionClient, now: Date, batchSize: number) {
    const cutoff = now.toISOString();
    const ended = DISCARDED_AT.toISOString();
    // The outer WHERE re-checks the claim, so a row re-saved after the snapshot stays live.
    return tx.$executeRaw`
      WITH due AS (
        SELECT merchant_id, user_id, form_key FROM form_drafts
        WHERE expires_at <= ${cutoff}::timestamptz AND expires_at > ${ended}::timestamptz
        ORDER BY expires_at
        LIMIT ${batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE form_drafts AS d
      SET fields = '{}'::jsonb, expires_at = ${ended}::timestamptz
      FROM due
      WHERE d.merchant_id = due.merchant_id AND d.user_id = due.user_id
        AND d.form_key = due.form_key
        AND d.expires_at <= ${cutoff}::timestamptz AND d.expires_at > ${ended}::timestamptz`;
  }
}
