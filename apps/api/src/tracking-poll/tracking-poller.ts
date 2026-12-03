import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CarrierCodeEnum, Prisma } from '@prisma/client';
import { formatStructuredLog } from '@shipde/config';
import { CarrierCallRecorder, MAX_LATENCY_MS } from '../carrier-health/carrier-call-recorder';
import { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import { CarrierIsolationError } from '../carrier-isolation/isolation-policy';
import { PrismaService } from '../prisma/prisma.service';
import { EVENT_ORDER, FINAL } from '../tracking/tracking-view';
import {
  checkResult,
  FAILURE_CAP_MS,
  failuresAfter,
  healthOutcome,
  nextDelayMs,
  POLL_LIMITS,
  POLLABLE,
  type CheckedEvent,
  type PollLimits,
  type PollOutcome,
} from './poll-policy';
import { claimDue, claimedShipments, seedSchedules, type PollShipment } from './poll-store';
import { TRACKING_SOURCE, type PollTarget, type TrackingSource } from './tracking-source';

export type { PollShipment } from './poll-store';

const RUN_INTERVAL_MS = 2 * 60_000;
/** Isolation capability and carrier-health operation of every poll call (FEAT-CAR-06/07/08). */
export const POLL_CAPABILITY = 'TRACKING_POLL';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type PollAttempt = {
  outcome: PollOutcome;
  events: CheckedEvent[];
  unmapped: number;
  retryAfterMs: number;
};
export type PollRunOutcome = {
  runId: string;
  seeded: number;
  claimed: number;
  stored: number;
  unmapped: number;
  outcomes: Partial<Record<PollOutcome, number>>;
};
/** `merchantId` limits a run to one shop (runbook reconciliation of an affected shop). */
export type PollRunOptions = { merchantId?: string; limits?: PollLimits };

/** The adapter answered UNAVAILABLE: thrown inside the isolated call so the circuit counts it. */
class ProviderUnavailable extends Error {}

const attemptOf = (outcome: PollOutcome, retryAfterMs = 0): PollAttempt => ({
  outcome,
  events: [],
  unmapped: 0,
  retryAfterMs: Number.isFinite(retryAfterMs) ? retryAfterMs : 0,
});

function logFailure(message: string, error: unknown) {
  // Never the message: a driver or adapter error can quote row values, tokens or addresses.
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
 * FEAT-TRK-02 A1: scheduled tracking polling and initial-history backfill. Each API instance runs
 * it; runs claim disjoint shipments with `FOR UPDATE SKIP LOCKED` and a lease, so no shipment is
 * polled twice at once and a crashed run's claim is retried after the lease. Calls go through
 * the per-account circuit (FEAT-CAR-08); accounts are polled concurrently and one account's slow
 * or failing carrier never delays another's (D5).
 */
@Injectable()
export class TrackingPoller implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierIsolationService) private readonly isolation: CarrierIsolationService,
    @Inject(CarrierCallRecorder) private readonly calls: CarrierCallRecorder,
    @Inject(TRACKING_SOURCE) private readonly source: TrackingSource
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
      await this.run();
    } catch (error) {
      logFailure('Tracking poll run failed', error);
    } finally {
      this.running = false;
    }
  }

  async run(options: PollRunOptions = {}): Promise<PollRunOutcome> {
    const runId = randomUUID();
    const limits = options.limits ?? POLL_LIMITS;
    const out: PollRunOutcome = {
      runId,
      seeded: 0,
      claimed: 0,
      stored: 0,
      unmapped: 0,
      outcomes: {},
    };
    const merchant = options.merchantId;
    if (merchant !== undefined && !(typeof merchant === 'string' && UUID.test(merchant)))
      throw new Error('Invalid tracking poll scope: merchantId');
    const carriers = [...new Set(this.source.carriers)].filter((code) =>
      Object.hasOwn(CarrierCodeEnum, code)
    );
    if (carriers.length === 0) return out;
    const filter = Prisma.sql`s.carrier_code::text IN (${Prisma.join(carriers)})${
      merchant ? Prisma.sql` AND s.merchant_id = ${merchant}::uuid` : Prisma.empty
    }`;
    out.seeded = await seedSchedules(this.db, filter, limits.seedSize);
    const claimed = await claimDue(this.db, filter, runId, limits);
    out.claimed = claimed.length;
    const byAccount = new Map<string, PollShipment[]>();
    for (const target of await claimedShipments(this.db, claimed)) {
      const list = byAccount.get(target.carrier_account_id) ?? [];
      list.push(target);
      byAccount.set(target.carrier_account_id, list);
    }
    // Accounts run side by side; within one account calls are sequential (bulkhead-friendly).
    await Promise.all(
      [...byAccount.values()].map(async (list) => {
        for (const target of list) await this.pollAndSave(target, runId, out);
      })
    );
    return out;
  }

  private async pollAndSave(target: PollShipment, runId: string, out: PollRunOutcome) {
    try {
      const attempt = POLLABLE.includes(target.current_status)
        ? await this.poll(target)
        : attemptOf('SKIPPED');
      const saved = await this.save(target, runId, attempt);
      out.stored += saved.stored;
      out.unmapped += attempt.unmapped;
      out.outcomes[saved.outcome] = (out.outcomes[saved.outcome] ?? 0) + 1;
    } catch (error) {
      // The lease expires and the shipment is polled again; other shipments carry on.
      logFailure('Tracking poll save failed', error);
    }
  }

  /** One isolated carrier call; its connector-health outcome is recorded when a call started. */
  async poll(target: PollShipment): Promise<PollAttempt> {
    const input: PollTarget = Object.freeze({
      merchant_id: target.merchant_id,
      carrier_account_id: target.carrier_account_id,
      carrier_code: target.carrier_code,
      tracking_code: target.tracking_code,
    });
    const key = {
      merchantId: target.merchant_id,
      accountId: target.carrier_account_id,
      capability: POLL_CAPABILITY,
    };
    const started = Date.now();
    let attempt: PollAttempt;
    try {
      const checked = await this.isolation.run(key, async (signal) => {
        const result = checkResult(await this.source.track(input, signal), Date.now());
        if (result.kind === 'UNAVAILABLE') throw new ProviderUnavailable();
        return result;
      });
      attempt =
        checked.kind === 'EVENTS'
          ? { ...attemptOf('SUCCEEDED'), events: checked.events, unmapped: checked.unmapped }
          : attemptOf(checked.kind);
    } catch (error) {
      if (error instanceof CarrierIsolationError) {
        attempt =
          error.reason === 'TIMEOUT'
            ? attemptOf('TIMEOUT')
            : attemptOf('DEFERRED', error.retryAfterMs ?? 0);
      } else {
        if (!(error instanceof ProviderUnavailable)) logFailure('Tracking poll call failed', error);
        attempt = attemptOf('UNAVAILABLE');
      }
    }
    const health = healthOutcome(attempt.outcome);
    if (health) {
      await this.calls.recordBestEffort({
        merchant_id: target.merchant_id,
        account_id: target.carrier_account_id,
        operation: POLL_CAPABILITY,
        outcome: health,
        latency_ms: Math.min(Math.max(Date.now() - started, 0), MAX_LATENCY_MS),
      });
    }
    return attempt;
  }

  /**
   * D4/D6: events are appended idempotently (BR-TRK-02: the (shipment, raw status, occurrence)
   * key drops repeats, whichever channel stored them first), then the schedule is written, all
   * in one transaction. A run whose lease was taken over updates no schedule row.
   */
  private save(target: PollShipment, runId: string, attempt: PollAttempt) {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      let stored = 0;
      let outcome = attempt.outcome;
      let recheckFinal = false;
      if (attempt.events.length > 0) {
        const created = await tx.shipmentEvent.createMany({
          data: attempt.events.map((event) => ({
            ...event,
            shipment_id: target.id,
            source: 'POLLING',
          })),
          skipDuplicates: true,
        });
        stored = created.count;
      }
      if (outcome === 'SUCCEEDED') {
        const latest = await tx.shipmentEvent.findFirst({
          where: { shipment_id: target.id, shipment: { merchant_id: target.merchant_id } },
          orderBy: EVENT_ORDER,
          select: { normalized_status: true },
        });
        // D6: polling ends only when no unmapped scan is left to store later (D4).
        if (latest && FINAL.has(latest.normalized_status) && attempt.unmapped === 0)
          outcome = 'FINAL';
        else if (latest && FINAL.has(latest.normalized_status)) recheckFinal = true;
      }
      const failures = failuresAfter(outcome, target.failures);
      const delay = recheckFinal
        ? FAILURE_CAP_MS
        : nextDelayMs(outcome, failures, attempt.retryAfterMs);
      const next =
        delay === null
          ? Prisma.sql`NULL`
          : Prisma.sql`now() + ${delay}::int * interval '1 millisecond'`;
      await tx.$executeRaw`
        UPDATE tracking_poll_states
        SET next_poll_at = ${next}, claim_token = NULL, last_polled_at = now(),
          last_outcome = ${outcome}, consecutive_failures = ${failures}::int,
          last_unmapped = ${Math.min(attempt.unmapped, 500)}::int
        WHERE shipment_id = ${target.id}::uuid AND claim_token = ${runId}::uuid`;
      return { stored, outcome };
    });
  }
}
