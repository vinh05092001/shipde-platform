import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { applyCarrierScans } from '../tracking-poll/apply-scans';
import { checkResult } from '../tracking-poll/poll-policy';
import { parseWebhook } from './webhook-payload';
import {
  DEAD_LETTER_EVENT_TYPE,
  failureDecision,
  PROCESSING_LIMITS,
  type ProcessingError,
  type UnmappedCode,
} from './webhook-processing-policy';

type Claimed = { event_id: string; attempts: number };
type Delivery = {
  id: string;
  merchant_id: string;
  carrier_account_id: string;
  raw_body: Uint8Array;
  account: { carrier_code: CarrierCodeEnum };
};

/** What one attempt decided, written in the attempt's own transaction. */
type Decision =
  | { kind: 'PROCESSED'; stored: number }
  | { kind: 'UNMAPPED'; code: UnmappedCode }
  | { kind: 'FAILURE'; error: ProcessingError };

export type ProcessingRunOutcome = {
  runId: string;
  claimed: number;
  processed: number;
  unmapped: number;
  retried: number;
  deadLettered: number;
  /** Rows whose lease another run took over: nothing of theirs was written. */
  lost: number;
};

function logFailure(message: string, error: unknown) {
  // Never the message: a driver error can quote row values or payload text.
  console.error(
    formatStructuredLog({
      level: 'error',
      service: 'api',
      message,
      metadata: { error: error instanceof Error ? error.constructor.name : 'unknown' },
    })
  );
}

/**
 * FEAT-TRK-01 processing slice (D11): turns stored carrier webhook deliveries into shipment
 * events. Every API replica runs the bounded loop; runs claim disjoint rows with
 * `FOR UPDATE SKIP LOCKED` and a lease, so a delivery is applied by one run at a time and a
 * crashed run's claim is retried after the lease. Each delivery is applied through the event path
 * the tracking poll uses (`applyCarrierScans`), so both channels map, dedupe and order alike.
 */
@Injectable()
export class CarrierWebhookProcessor implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), PROCESSING_LIMITS.intervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One scheduled tick; ticks of one process never overlap. */
  async tick(): Promise<ProcessingRunOutcome | undefined> {
    if (this.running) return undefined;
    this.running = true;
    try {
      return await this.run();
    } catch (error) {
      logFailure('Carrier webhook processing run failed', error);
      return undefined;
    } finally {
      this.running = false;
    }
  }

  async run(): Promise<ProcessingRunOutcome> {
    const runId = randomUUID();
    const out: ProcessingRunOutcome = {
      runId,
      claimed: 0,
      processed: 0,
      unmapped: 0,
      retried: 0,
      deadLettered: 0,
      lost: 0,
    };
    for (let batch = 0; batch < PROCESSING_LIMITS.maxBatchesPerTick; batch += 1) {
      const claimed = await this.claim(runId);
      out.claimed += claimed.length;
      for (const row of claimed) await this.processOne(row, runId, out);
      if (claimed.length < PROCESSING_LIMITS.batchSize) break;
    }
    return out;
  }

  /**
   * One READ COMMITTED statement: due rows are locked with SKIP LOCKED, leased and stamped with
   * this run's token; the outer WHERE re-checks due-ness on the locked row version.
   */
  private claim(runId: string): Promise<Claimed[]> {
    return this.db.$queryRaw<Claimed[]>`
      WITH due AS (
        SELECT p.event_id FROM carrier_webhook_processing p
        WHERE p.status IN ('PENDING', 'FAILED') AND p.next_attempt_at <= now()
        ORDER BY p.next_attempt_at, p.event_id
        LIMIT ${PROCESSING_LIMITS.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE carrier_webhook_processing AS t
      SET next_attempt_at = now() + ${PROCESSING_LIMITS.leaseMs}::int * interval '1 millisecond',
        claim_token = ${runId}::uuid
      FROM due
      WHERE t.event_id = due.event_id AND t.status IN ('PENDING', 'FAILED')
        AND t.next_attempt_at <= now()
      RETURNING t.event_id::text AS event_id, t.attempts AS attempts`;
  }

  /** Applies one claimed delivery; an unexpected error becomes a retried PROCESSING_ERROR. */
  async processOne(row: Claimed, runId: string, out: ProcessingRunOutcome): Promise<void> {
    let decision: Decision | null;
    try {
      decision = await this.db.$transaction((tx) => this.attempt(tx, row, runId));
    } catch (error) {
      logFailure('Carrier webhook processing failed', error);
      decision = { kind: 'FAILURE', error: 'PROCESSING_ERROR' };
      try {
        const written = await this.db.$transaction((tx) =>
          this.recordFailure(tx, row, runId, 'PROCESSING_ERROR')
        );
        if (!written) decision = null;
      } catch (recordError) {
        // The lease expires and the delivery is claimed again.
        logFailure('Carrier webhook failure record failed', recordError);
        return;
      }
    }
    if (decision === null) {
      out.lost += 1;
      return;
    }
    if (decision.kind === 'PROCESSED') out.processed += 1;
    else if (decision.kind === 'UNMAPPED') out.unmapped += 1;
    else if (failureDecision(row.attempts, decision.error).status === 'DEAD_LETTER')
      out.deadLettered += 1;
    else out.retried += 1;
  }

  private async attempt(
    tx: Prisma.TransactionClient,
    row: Claimed,
    runId: string
  ): Promise<Decision | null> {
    if (!(await this.held(tx, row.event_id, runId))) return null;
    const delivery = await tx.carrierWebhookEvent.findUnique({
      where: { id: row.event_id },
      select: {
        id: true,
        merchant_id: true,
        carrier_account_id: true,
        raw_body: true,
        account: { select: { carrier_code: true } },
      },
    });
    // Deleted with its account (cascade): the processing row went with it.
    if (!delivery) return null;
    const decision = await this.decide(tx, delivery);
    if (decision.kind === 'FAILURE') {
      await this.recordFailure(tx, row, runId, decision.error, delivery);
      return decision;
    }
    const stored = decision.kind === 'PROCESSED' ? decision.stored : 0;
    const status = decision.kind;
    const lastError = decision.kind === 'UNMAPPED' ? decision.code : null;
    await tx.$executeRaw`
      UPDATE carrier_webhook_processing
      SET status = ${status}, attempts = attempts + 1, last_error = ${lastError}::varchar,
        stored_events = ${stored}::int, processed_at = now(), claim_token = NULL,
        next_attempt_at = now()
      WHERE event_id = ${row.event_id}::uuid AND claim_token = ${runId}::uuid`;
    return decision;
  }

  /** Maps and applies one delivery; never throws for a carrier-side problem. */
  private async decide(tx: Prisma.TransactionClient, delivery: Delivery): Promise<Decision> {
    const carrier = delivery.account.carrier_code;
    const parsed = parseWebhook(carrier, delivery.raw_body);
    if (parsed.kind === 'NO_ADAPTER') return { kind: 'UNMAPPED', code: 'NO_PAYLOAD_ADAPTER' };
    if (parsed.kind === 'INVALID_PAYLOAD') return { kind: 'FAILURE', error: 'INVALID_PAYLOAD' };
    // The same untrusted-input checks a polled answer gets (FEAT-TRK-02 D7).
    const checked = checkResult({ kind: 'EVENTS', events: parsed.events }, Date.now());
    if (checked.kind !== 'EVENTS' || checked.events.length === 0)
      return { kind: 'FAILURE', error: 'INVALID_PAYLOAD' };
    const shipment = await tx.shipment.findUnique({
      where: {
        merchant_id_tracking_code: {
          merchant_id: delivery.merchant_id,
          tracking_code: parsed.trackingCode,
        },
      },
      select: { id: true, merchant_id: true, carrier_account_id: true, carrier_code: true },
    });
    // The shipment may not be committed yet when the carrier calls back first: retried.
    if (!shipment) return { kind: 'FAILURE', error: 'SHIPMENT_NOT_FOUND' };
    // Tenant and account come from the verified delivery; another account's waybill is refused.
    if (shipment.carrier_account_id !== delivery.carrier_account_id || shipment.carrier_code !== carrier)
      return { kind: 'FAILURE', error: 'SHIPMENT_ACCOUNT_MISMATCH' };
    const applied = await applyCarrierScans(tx, shipment, checked.events, 'WEBHOOK');
    if (applied.mapped.events.length === 0) {
      const reason = [...applied.mapped.unmapped.values()][0] ?? 'RAW_STATUS_NOT_MAPPED';
      return { kind: 'UNMAPPED', code: reason };
    }
    return { kind: 'PROCESSED', stored: applied.stored };
  }

  private async held(tx: Prisma.TransactionClient, eventId: string, runId: string) {
    const rows = await tx.$queryRaw<unknown[]>`
      SELECT 1 FROM carrier_webhook_processing
      WHERE event_id = ${eventId}::uuid AND claim_token = ${runId}::uuid
      FOR UPDATE`;
    return rows.length > 0;
  }

  /**
   * A failed attempt: retried with backoff, or dead-lettered. A dead letter also writes one FAILED
   * outbox row (identifiers and the reason code only), which /admin/jobs lists for operators.
   * Returns false when the lease was taken over and nothing was written.
   */
  private async recordFailure(
    tx: Prisma.TransactionClient,
    row: Claimed,
    runId: string,
    error: ProcessingError,
    known?: Pick<Delivery, 'id' | 'merchant_id' | 'carrier_account_id'>
  ): Promise<boolean> {
    if (!known && !(await this.held(tx, row.event_id, runId))) return false;
    const next = failureDecision(row.attempts, error);
    const delayMs = next.status === 'FAILED' ? next.delayMs : 0;
    const updated = await tx.$executeRaw`
      UPDATE carrier_webhook_processing
      SET status = ${next.status}, attempts = ${next.attempts}::int, last_error = ${error},
        claim_token = NULL,
        next_attempt_at = now() + ${delayMs}::int * interval '1 millisecond',
        processed_at = ${next.status === 'DEAD_LETTER' ? new Date() : null}::timestamptz
      WHERE event_id = ${row.event_id}::uuid AND claim_token = ${runId}::uuid`;
    if (updated === 0) return false;
    if (next.status === 'DEAD_LETTER') {
      const delivery =
        known ??
        (await tx.carrierWebhookEvent.findUnique({
          where: { id: row.event_id },
          select: { id: true, merchant_id: true, carrier_account_id: true },
        }));
      await tx.outboxEvent.create({
        data: {
          event_type: DEAD_LETTER_EVENT_TYPE,
          status: 'FAILED',
          attempts: next.attempts,
          last_error: error,
          correlation_id: `carrier-webhook:${row.event_id}`,
          idempotency_key: `carrier-webhook-dead-letter:${row.event_id}:${next.attempts}`,
          payload: {
            carrier_webhook_event_id: row.event_id,
            merchant_id: delivery?.merchant_id ?? null,
            carrier_account_id: delivery?.carrier_account_id ?? null,
            reason: error,
          },
        },
      });
    }
    return true;
  }
}
