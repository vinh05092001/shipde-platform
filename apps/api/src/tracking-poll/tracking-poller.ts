import { randomUUID } from 'node:crypto';
import { Inject, Injectable, OnModuleDestroy, OnModuleInit, Optional } from '@nestjs/common';
import { CarrierCodeEnum, Prisma } from '@prisma/client';
import {
  DEFAULT_TRACKING_POLL,
  formatStructuredLog,
  TRACKING_POLL_INTERVAL_MS,
  type TrackingPollConfig,
} from '@shipde/config';
import { CarrierCallRecorder, MAX_LATENCY_MS } from '../carrier-health/carrier-call-recorder';
import {
  CarrierCallNotStarted,
  CarrierIsolationService,
} from '../carrier-isolation/carrier-isolation.service';
import { CarrierIsolationError } from '../carrier-isolation/isolation-policy';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { EVENT_ORDER, FINAL } from '../tracking/tracking-view';
import { releasePermit, takePermit } from './poll-permits';
import {
  checkResult,
  FAILURE_CAP_MS,
  failuresAfter,
  healthOutcome,
  nextDelayMs,
  POLLABLE,
  POLL_LIMITS,
  type CheckedEvent,
  type PollOutcome,
} from './poll-policy';
import {
  countDue,
  yieldClaims,
  claimDue,
  claimedShipments,
  pollFilter,
  seedSchedules,
  type PollShipment,
} from './poll-store';
import { prepareCall, TRACKING_SOURCE, type TrackingSource } from './tracking-source';
import { queueUnmapped } from './unmapped-queue';
import { mapPolledScans, type MappedScans } from './version-mapping';

export type { PollShipment } from './poll-store';

export interface PollClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}
const realClock: PollClock = {
  now: () => performance.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
const POLL_CLOCK = Symbol('tracking poll clock');
const SAVE_MARGIN_MS = 1000;

interface RunBudget {
  latestStart: number;
  paused: Set<CarrierCodeEnum>;
  polled: number;
  deferred: number;
}

/** Isolation capability and carrier-health operation of every poll call (FEAT-CAR-06/07/08). */
export const POLL_CAPABILITY = 'TRACKING_POLL';
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

export type PollAttempt = { outcome: PollOutcome; events: CheckedEvent[]; retryAfterMs: number };
export type PollRunOutcome = {
  runId: string;
  seeded: number;
  claimed: number;
  stored: number;
  unmapped: number;
  /** Shipments whose lease another run took over: nothing of theirs was written (D5). */
  lost: number;
  outcomes: Partial<Record<PollOutcome, number>>;
};
/**
 * `merchantId` limits a run to one shop (runbook reconciliation of an affected shop). Batch size
 * and lease are fixed (D5) and cannot be passed.
 */
export type PollRunOptions = { merchantId?: string };

/** The adapter answered UNAVAILABLE: thrown inside the isolated call so the circuit counts it. */
class ProviderUnavailable extends Error {}

const attemptOf = (outcome: PollOutcome, retryAfterMs = 0): PollAttempt => ({
  outcome,
  events: [],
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
  private nextCarrier = 0;
  /** Accounts this process is polling now; a later tick claims only other accounts (D5). */
  private readonly busy = new Set<string>();
  /** Seeding and claiming run one at a time so a busy account is excluded before the next claim. */
  private claiming: Promise<unknown> = Promise.resolve();

  private readonly config: TrackingPollConfig;

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierIsolationService) private readonly isolation: CarrierIsolationService,
    @Inject(CarrierCallRecorder) private readonly calls: CarrierCallRecorder,
    @Inject(TRACKING_SOURCE) private readonly source: TrackingSource,
    @Optional() @Inject(APP_CONFIG) config: Partial<TrackingPollConfig> = {},
    @Optional() @Inject(POLL_CLOCK) private readonly clock: PollClock = realClock
  ) {
    this.config = { ...DEFAULT_TRACKING_POLL, ...config };
  }

  /** Whether any carrier is polled at all: false while no tracking source is bound (D12, D17). */
  get polling(): boolean {
    return this.source.carriers.some((code) => Object.hasOwn(CarrierCodeEnum, code));
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), TRACKING_POLL_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    clearInterval(this.timer);
  }

  /** One scheduled run. Runs may overlap; each claims only idle accounts, so none waits (D5). */
  async tick(): Promise<PollRunOutcome | undefined> {
    try {
      return await this.run();
    } catch (error) {
      logFailure('Tracking poll run failed', error);
      return undefined;
    }
  }

  async run(options: PollRunOptions = {}): Promise<PollRunOutcome> {
    const runId = randomUUID();
    const out: PollRunOutcome = {
      runId,
      seeded: 0,
      claimed: 0,
      stored: 0,
      unmapped: 0,
      lost: 0,
      outcomes: {},
    };
    const merchant = options.merchantId;
    if (merchant !== undefined && !(typeof merchant === 'string' && UUID.test(merchant)))
      throw new Error('Invalid tracking poll scope: merchantId');
    const carriers = [...new Set(this.source.carriers)].filter((code) =>
      Object.hasOwn(CarrierCodeEnum, code)
    );
    const budget = this.newBudget();
    const size = merchant ? POLL_LIMITS.batchSize : this.config.TRACKING_POLL_BATCH_SIZE;
    let batches = merchant ? 1 : this.config.TRACKING_POLL_MAX_BATCHES;
    // Reconciliation has one mixed batch. Scheduled carriers claim independently, so a slow
    // carrier cannot hold up the next batch for another carrier.
    const drain = async (scope: CarrierCodeEnum[]) => {
      let seedMore = true;
      while (
        batches > 0 &&
        this.clock.now() <= budget.latestStart &&
        scope.some((c) => !budget.paused.has(c))
      ) {
        const batch = await this.exclusive(async () => {
          if (batches === 0 || this.clock.now() > budget.latestStart) return null;
          const filter = pollFilter(scope, merchant, [...this.busy]);
          if (seedMore) {
            const limit = Math.max(size, POLL_LIMITS.seedSize);
            const seeded = await seedSchedules(this.db, filter, limit);
            out.seeded += seeded;
            seedMore = seeded === limit;
          }
          if (this.clock.now() > budget.latestStart) return null;
          const claims = await claimDue(this.db, filter, runId, size);
          if (!claims.length) return null;
          batches--;
          out.claimed += claims.length;
          const targets = await claimedShipments(this.db, claims);
          for (const row of targets) this.busy.add(row.carrier_account_id);
          return { targets, full: claims.length === size };
        });
        if (!batch) break;
        await this.processBatch(batch.targets, out, budget);
        if (!batch.full || this.clock.now() >= budget.latestStart) break;
      }
    };
    if (carriers.length) {
      if (merchant) await drain(carriers);
      else {
        // Rotate first claim when the run has fewer batches than active carriers.
        const offset = this.nextCarrier % carriers.length;
        this.nextCarrier = (offset + 1) % carriers.length;
        const ordered = [...carriers.slice(offset), ...carriers.slice(0, offset)];
        await Promise.all(ordered.map((carrier) => drain([carrier])));
      }
    }
    const remainingDue = carriers.length
      ? await countDue(this.db, pollFilter(carriers, merchant, []))
      : 0;
    console.info(
      formatStructuredLog({
        level: 'info',
        service: 'api',
        message: 'Tracking poll run',
        metadata: {
          runId,
          claimed: out.claimed,
          polled: budget.polled,
          deferred: budget.deferred,
          remainingDue,
        },
      })
    );
    return out;
  }

  private async processBatch(targets: PollShipment[], out: PollRunOutcome, budget: RunBudget) {
    const byCarrier = new Map<CarrierCodeEnum, Map<string, PollShipment[]>>();
    for (const row of targets) {
      const accounts = byCarrier.get(row.carrier_code) ?? new Map<string, PollShipment[]>();
      const rows = accounts.get(row.carrier_account_id) ?? [];
      rows.push(row);
      accounts.set(row.carrier_account_id, rows);
      byCarrier.set(row.carrier_code, accounts);
    }
    const yielded: string[] = [];
    await Promise.all(
      [...byCarrier.values()].map(async (accounts) => {
        const queue = [...accounts.values()];
        const worker = async () => {
          for (let rows = queue.shift(); rows; rows = queue.shift()) {
            const row = rows.shift()!;
            if (!(await this.pollAndSave(row, out.runId, out, budget))) yielded.push(row.id);
            if (rows.length) queue.push(rows);
            else this.busy.delete(row.carrier_account_id);
          }
        };
        const workers = Math.min(
          queue.length,
          this.config.TRACKING_POLL_CARRIER_CONCURRENCY,
          this.config.TRACKING_POLL_CARRIER_RPS
        );
        await Promise.all(Array.from({ length: workers }, worker));
      })
    );
    budget.deferred += yielded.length;
    await yieldClaims(this.db, yielded, out.runId);
  }

  private newBudget(): RunBudget {
    return {
      latestStart:
        this.clock.now() +
        this.config.TRACKING_POLL_RUN_BUDGET_MS -
        this.isolation.timeoutMs -
        SAVE_MARGIN_MS,
      paused: new Set(),
      polled: 0,
      deferred: 0,
    };
  }

  private stopped(carrier: CarrierCodeEnum, budget: RunBudget) {
    return this.clock.now() > budget.latestStart || budget.paused.has(carrier);
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.claiming.then(work, work);
    this.claiming = next.catch(() => undefined);
    return next;
  }

  private async pollAndSave(
    target: PollShipment,
    runId: string,
    out: PollRunOutcome,
    budget: RunBudget
  ): Promise<boolean> {
    try {
      // A shipment recorded final stops here: no later version can map its old scans (A3 D22).
      if (this.stopped(target.carrier_code, budget)) return false;
      const skip = !POLLABLE.includes(target.current_status);
      const attempt = skip ? attemptOf('SKIPPED') : await this.attempt(target, budget);
      if (!attempt) return false;
      if (attempt.outcome === 'DEFERRED') budget.deferred++;
      const saved = await this.save(target, runId, attempt);
      if (saved === null) {
        out.lost += 1;
        return true;
      }
      out.stored += saved.stored;
      out.unmapped += saved.unmapped;
      out.outcomes[saved.outcome] = (out.outcomes[saved.outcome] ?? 0) + 1;
    } catch (error) {
      // The lease expires and the shipment is polled again; other shipments carry on.
      logFailure('Tracking poll save failed', error);
    }
    return true;
  }

  /** One isolated carrier call; its connector-health outcome is recorded when a call started. */
  async poll(target: PollShipment): Promise<PollAttempt> {
    const attempt = await this.attempt(target, this.newBudget());
    return attempt ?? attemptOf('DEFERRED');
  }

  private async waitForPermit(carrier: CarrierCodeEnum, budget: RunBudget) {
    while (!this.stopped(carrier, budget)) {
      const permit = await takePermit(this.db, carrier, this.config);
      if (permit) return permit;
      const remaining = budget.latestStart - this.clock.now();
      if (remaining <= 0 || budget.paused.has(carrier)) return null;
      await this.clock.sleep(Math.min(50, remaining));
    }
    return null;
  }

  private async attempt(target: PollShipment, budget: RunBudget): Promise<PollAttempt | null> {
    const input = Object.freeze({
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
    const call = await prepareCall(this.source, input); // D9: refused before any call: deferred
    if (this.stopped(target.carrier_code, budget)) return null;
    if (!call) return attemptOf('DEFERRED', FAILURE_CAP_MS);
    const carrier = target.carrier_code;
    const permit = await this.waitForPermit(carrier, budget);
    if (!permit) return null;
    const release = async (elapsed: number) => {
      try {
        await releasePermit(this.db, carrier, permit, elapsed);
      } catch (error) {
        logFailure('Tracking poll permit release failed', error);
      }
    };
    let dispatched = false;
    let releasing: Promise<void> | undefined;
    const started = Date.now();
    let attempt: PollAttempt;
    try {
      if (this.stopped(carrier, budget)) return null;
      const checked = await this.isolation.run(key, async (signal) => {
        // Isolation invokes the callback in a later microtask. Recheck at dispatch, too.
        if (this.stopped(carrier, budget)) throw new CarrierCallNotStarted();
        dispatched = true;
        budget.polled++;
        const start = this.clock.now();
        let raw;
        try {
          raw = await call(signal);
          if (
            raw?.kind === 'RATE_LIMITED' ||
            (raw?.kind === 'UNAVAILABLE' && raw.serverError === true)
          ) {
            budget.paused.add(carrier);
          }
        } finally {
          // Keep the permit until the adapter settles, including after an isolation timeout.
          releasing = release(this.clock.now() - start);
        }
        const result = checkResult(raw, Date.now());
        if (result.kind === 'UNAVAILABLE') throw new ProviderUnavailable();
        return result;
      });
      attempt =
        checked.kind === 'EVENTS'
          ? { ...attemptOf('SUCCEEDED'), events: checked.events }
          : attemptOf(checked.kind);
    } catch (error) {
      if (error instanceof CarrierCallNotStarted) return null;
      if (error instanceof CarrierIsolationError) {
        attempt =
          error.reason === 'TIMEOUT'
            ? attemptOf('TIMEOUT')
            : attemptOf('DEFERRED', error.retryAfterMs ?? 0);
      } else {
        if (!(error instanceof ProviderUnavailable)) logFailure('Tracking poll call failed', error);
        attempt = attemptOf('UNAVAILABLE');
      }
    } finally {
      if (!dispatched) await release(0);
      else await releasing;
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
   * D4/D6: scans are mapped by the version in force at each (A3 D18) and appended idempotently
   * (BR-TRK-02: the (shipment, raw status, occurrence) key drops repeats, whichever channel stored
   * them first); unmapped raw statuses are queued (D20); then the schedule is written, all in one
   * transaction. A run whose lease was taken over writes nothing and returns null (D21).
   */
  private save(target: PollShipment, runId: string, attempt: PollAttempt) {
    return this.db.$transaction(async (tx: Prisma.TransactionClient) => {
      // Lock the schedule row first: a run whose lease was taken over writes nothing, not even
      // events (READ COMMITTED; a new claimer skips the locked row until this commits).
      const held = await tx.$queryRaw<unknown[]>`
        SELECT 1 FROM tracking_poll_states
        WHERE shipment_id = ${target.id}::uuid AND claim_token = ${runId}::uuid
        FOR UPDATE`;
      if (held.length === 0) return null;
      const answered = attempt.outcome === 'SUCCEEDED';
      const scans: MappedScans = answered
        ? await mapPolledScans(tx, target.carrier_code, attempt.events)
        : { events: [], unmappedScans: 0, unmapped: new Map() };
      let stored = 0;
      let outcome = attempt.outcome;
      if (scans.events.length > 0) {
        const created = await tx.shipmentEvent.createMany({
          data: scans.events.map((event) => ({
            ...event,
            shipment_id: target.id,
            source: 'POLLING',
          })),
          skipDuplicates: true,
        });
        stored = created.count;
      }
      await queueUnmapped(tx, target.carrier_code, scans.unmapped);
      if (outcome === 'SUCCEEDED') {
        const latest = await tx.shipmentEvent.findFirst({
          where: { shipment_id: target.id, shipment: { merchant_id: target.merchant_id } },
          orderBy: EVENT_ORDER,
          select: { normalized_status: true },
        });
        // A3 D22: a final status ends polling even with unmapped scans; the count is kept.
        if (latest && FINAL.has(latest.normalized_status)) outcome = 'FINAL';
      }
      // Only an answer replaces the unmapped count; a failed or deferred poll keeps it (D6).
      const unmapped = answered ? scans.unmappedScans : target.unmapped;
      const failures = failuresAfter(outcome, target.failures);
      const delay = nextDelayMs(outcome, failures, attempt.retryAfterMs);
      const next =
        delay === null
          ? Prisma.sql`NULL`
          : Prisma.sql`now() + ${delay}::int * interval '1 millisecond'`;
      await tx.$executeRaw`
        UPDATE tracking_poll_states
        SET next_poll_at = ${next}, claim_token = NULL, last_polled_at = now(),
          last_outcome = ${outcome}, consecutive_failures = ${failures}::int,
          last_unmapped = ${Math.min(unmapped, 500)}::int
        WHERE shipment_id = ${target.id}::uuid AND claim_token = ${runId}::uuid`;
      return { stored, outcome, unmapped: answered ? scans.unmappedScans : 0 };
    });
  }
}
