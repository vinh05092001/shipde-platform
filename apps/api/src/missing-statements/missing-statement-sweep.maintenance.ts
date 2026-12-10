import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { runAsMoneyOperator } from '../prisma/tenant-context';
import { advanceSettlementCutoffPage } from '../settlement-thresholds/settlement-cutoffs';
import { type SweepCursor, sweepMissingStatements } from './missing-statement-sweep';

/** D9: every 5 minutes; milestones are whole days apart, so a state change is seen in time. */
export const SWEEP_INTERVAL_MS = 300_000;
/** D10: at most this many batches per pass; the cursor carries on at the next tick. */
export const SWEEP_BATCHES_PER_PASS = 10;

/** FEAT-MIS-02 A2: the scheduled missing-statement re-evaluation in the API process (D9-D12). */
@Injectable()
export class MissingStatementSweepMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private cutoffCursor: { merchant_id: string; carrier_account_id: string } | null = null;
  /** Where the next batch starts; null starts from the first candidate. */
  cursor: SweepCursor | null = null;

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), SWEEP_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** One pass at one clock; a pass still running skips the next tick instead of overlapping it. */
  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    const total = { appended: 0, unchanged: 0, failed: 0 };
    try {
      try {
        this.cutoffCursor = await runAsMoneyOperator(() =>
          advanceSettlementCutoffPage(this.db, now, this.cutoffCursor)
        );
      } catch (err) {
        this.log('settlement cutoff scan failed', {
          error: (err as object)?.constructor?.name ?? 'unknown',
        });
      }
      for (let batch = 0; batch < SWEEP_BATCHES_PER_PASS; batch += 1) {
        const result = await runAsMoneyOperator(() =>
          sweepMissingStatements(this.db, { now, after: this.cursor })
        );
        total.appended += result.appended;
        total.unchanged += result.unchanged;
        total.failed += result.failed;
        this.cursor = result.next;
        if (result.next === null) break;
      }
      if (total.failed) this.log('missing statement sweep skipped waybills', total);
    } catch (err) {
      // Only the error class: driver messages can echo query arguments.
      this.log('missing statement sweep failed', {
        error: (err as object)?.constructor?.name ?? 'unknown',
      });
    } finally {
      this.running = false;
    }
  }

  private log(message: string, metadata: Record<string, unknown>) {
    console.error(formatStructuredLog({ level: 'error', service: 'api', message, metadata }));
  }
}
