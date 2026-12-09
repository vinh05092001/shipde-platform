import { randomUUID } from 'node:crypto';
import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import { type AppConfig, formatStructuredLog } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { advanceShipmentStatus, applyCarrierScans } from '../tracking-poll/apply-scans';
import { checkResult } from '../tracking-poll/poll-policy';
import { parseWebhook } from './webhook-payload';
import {
  failureDecision,
  PROCESSING_LIMITS,
  type ProcessingError,
  type UnmappedCode,
} from './webhook-processing-policy';

type Claim = { id: string; merchant_id: string; attempts: number };
type Delivery = {
  carrier_account_id: string;
  carrier_code: CarrierCodeEnum;
  raw_body: Uint8Array;
  received_at: Date;
};
type Outcome =
  | { status: 'PROCESSED'; error: null }
  | { status: 'UNMAPPED'; error: UnmappedCode }
  | { status: 'FAILED'; error: ProcessingError; delayMs: number }
  | { status: 'DEAD_LETTER'; error: ProcessingError };

function failure(claim: Claim, error: ProcessingError): Outcome {
  return { ...failureDecision(claim.attempts, error), error };
}

@Injectable()
export class CarrierWebhookProcessor implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(APP_CONFIG) private readonly config: Pick<AppConfig, 'CARRIER_WEBHOOK_RETENTION_DAYS'>
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => {
      this.running ??= this.run()
        .catch(() => {
          console.error(
            formatStructuredLog({
              level: 'error',
              service: 'api',
              message: 'Carrier webhook processing run failed',
            })
          );
        })
        .finally(() => {
          this.running = undefined;
        });
    }, PROCESSING_LIMITS.intervalMs);
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearInterval(this.timer);
    await this.running;
  }

  async run(): Promise<void> {
    const deadline = performance.now() + PROCESSING_LIMITS.budgetMs;
    const token = randomUUID();
    // Always give retention a turn, including during a continuous intake backlog.
    const days = this.config.CARRIER_WEBHOOK_RETENTION_DAYS ?? 30;
    await this.db.$executeRaw`
      WITH expired AS (
        SELECT id FROM carrier_webhook_events
        WHERE processed_at IS NOT NULL AND raw_body IS NOT NULL
          AND processed_at < now() - ${days}::int * interval '1 day'
        ORDER BY processed_at, id LIMIT ${PROCESSING_LIMITS.batchSize}
        FOR UPDATE SKIP LOCKED
      )
      UPDATE carrier_webhook_events e SET raw_body = NULL FROM expired WHERE e.id = expired.id`;

    for (let n = 0; n < PROCESSING_LIMITS.batchSize && performance.now() < deadline; n++) {
      // Lease only the next delivery. A budget boundary never strands an unstarted batch.
      const [claim] = await this.db.$queryRaw<Claim[]>`
        WITH due AS (
          SELECT id FROM carrier_webhook_events
          WHERE status IN ('PENDING', 'FAILED') AND next_attempt_at <= now()
          ORDER BY next_attempt_at, id LIMIT 1 FOR UPDATE SKIP LOCKED
        )
        UPDATE carrier_webhook_events e SET claim_token = ${token}::uuid,
          next_attempt_at = now() + ${PROCESSING_LIMITS.leaseMs}::int * interval '1 millisecond'
        FROM due WHERE e.id = due.id RETURNING e.id, e.merchant_id, e.attempts`;
      if (!claim) break;
      const remainingMs = Math.max(1, Math.ceil(deadline - performance.now()));
      try {
        await this.db.$transaction(
          async (tx) => {
            // A shipment can be locked by another API command. Bound the server-side wait too.
            await tx.$queryRaw`SELECT set_config('lock_timeout', ${String(remainingMs)}, true)`;
            const [row] = await tx.$queryRaw<Delivery[]>`
            SELECT e.carrier_account_id, a.carrier_code, e.raw_body, e.received_at
            FROM carrier_webhook_events e JOIN carrier_accounts a
              ON (a.merchant_id, a.id) = (e.merchant_id, e.carrier_account_id)
            WHERE e.id = ${claim.id}::uuid AND e.merchant_id = ${claim.merchant_id}::uuid
              AND e.claim_token = ${token}::uuid FOR UPDATE OF e`;
            if (!row) return;
            const outcome = await this.apply(tx, claim, row);
            await this.finish(tx, claim, token, outcome);
          },
          { timeout: remainingMs, maxWait: remainingMs }
        );
      } catch {
        // The attempt rolled back, or its commit acknowledgement was lost. The fence below
        // changes only an unfinished claim. If the database is down the lease expires.
        await this.finish(this.db, claim, token, failure(claim, 'PROCESSING_ERROR'));
      }
    }
  }

  private async apply(tx: Prisma.TransactionClient, claim: Claim, row: Delivery): Promise<Outcome> {
    const parsed = parseWebhook(row.carrier_code, row.raw_body);
    if (parsed.kind === 'NO_ADAPTER') return { status: 'UNMAPPED', error: 'NO_PAYLOAD_ADAPTER' };
    if (parsed.kind === 'INVALID_PAYLOAD') return failure(claim, 'INVALID_PAYLOAD');
    const scans = checkResult({ kind: 'EVENTS', events: parsed.events }, row.received_at.getTime());
    if (scans.kind !== 'EVENTS') return failure(claim, 'INVALID_PAYLOAD');

    const [shipment] = await tx.$queryRaw<
      { id: string; merchant_id: string; carrier_code: CarrierCodeEnum }[]
    >`
      SELECT id, merchant_id, carrier_code FROM shipments
      WHERE merchant_id = ${claim.merchant_id}::uuid AND carrier_account_id = ${row.carrier_account_id}::uuid
        AND carrier_code = ${row.carrier_code}::"CarrierCodeEnum" AND tracking_code = ${parsed.trackingCode}
      FOR NO KEY UPDATE`;
    if (!shipment) return failure(claim, 'SHIPMENT_NOT_FOUND');
    const { mapped } = await applyCarrierScans(tx, shipment, scans.events, 'WEBHOOK');
    const reason = mapped.unmapped.get(scans.events[0].raw_status);
    if (reason) return { status: 'UNMAPPED', error: reason };
    // Even when polling already stored this scan, project the newest ledger event.
    await advanceShipmentStatus(tx, shipment);
    return { status: 'PROCESSED', error: null };
  }

  private finish(tx: Prisma.TransactionClient, claim: Claim, token: string, outcome: Outcome) {
    const delay = outcome.status === 'FAILED' ? outcome.delayMs : 0;
    return tx.$executeRaw`
      UPDATE carrier_webhook_events SET status = ${outcome.status}, attempts = attempts + 1,
        claim_token = NULL, last_error = ${outcome.error}::varchar,
        processed_at = CASE WHEN ${outcome.status} = 'FAILED' THEN NULL ELSE now() END,
        next_attempt_at = now() + ${delay}::int * interval '1 millisecond'
      WHERE id = ${claim.id}::uuid AND merchant_id = ${claim.merchant_id}::uuid AND claim_token = ${token}::uuid`;
  }
}
