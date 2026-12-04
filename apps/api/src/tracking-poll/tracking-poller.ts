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
  POLLABLE,
  type CheckedEvent,
  type PollOutcome,
} from './poll-policy';
import {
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

const RUN_INTERVAL_MS = 2 * 60_000;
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
  /** Accounts this process is polling now; a later tick claims only other accounts (D5). */
  private readonly busy = new Set<string>();
  /** Seeding and claiming run one at a time so a busy account is excluded before the next claim. */
  private claiming: Promise<unknown> = Promise.resolve();

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(CarrierIsolationService) private readonly isolation: CarrierIsolationService,
    @Inject(CarrierCallRecorder) private readonly calls: CarrierCallRecorder,
    @Inject(TRACKING_SOURCE) private readonly source: TrackingSource
  ) {}

  /** Whether any carrier is polled at all: false while no tracking source is bound (D12, D17). */
  get polling(): boolean {
    return this.source.carriers.some((code) => Object.hasOwn(CarrierCodeEnum, code));
  }

  onModuleInit(): void {
    this.timer = setInterval(() => void this.tick(), RUN_INTERVAL_MS);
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
    if (carriers.length === 0) return out;
    const byAccount = await this.exclusive(async () => {
      const filter = pollFilter(carriers, merchant, [...this.busy]);
      out.seeded = await seedSchedules(this.db, filter);
      const claimed = await claimDue(this.db, filter, runId);
      out.claimed = claimed.length;
      const groups = new Map<string, PollShipment[]>();
      for (const target of await claimedShipments(this.db, claimed)) {
        const list = groups.get(target.carrier_account_id) ?? [];
        list.push(target);
        groups.set(target.carrier_account_id, list);
      }
      for (const account of groups.keys()) this.busy.add(account);
      return groups;
    });
    // Accounts run side by side; within one account calls are sequential (bulkhead-friendly).
    await Promise.all(
      [...byAccount].map(async ([account, list]) => {
        try {
          for (const target of list) await this.pollAndSave(target, runId, out);
        } finally {
          this.busy.delete(account);
        }
      })
    );
    return out;
  }

  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.claiming.then(work, work);
    this.claiming = next.catch(() => undefined);
    return next;
  }

  private async pollAndSave(target: PollShipment, runId: string, out: PollRunOutcome) {
    try {
      // A shipment recorded final stops here: no later version can map its old scans (A3 D22).
      const skip = !POLLABLE.includes(target.current_status);
      const attempt = skip ? attemptOf('SKIPPED') : await this.poll(target);
      const saved = await this.save(target, runId, attempt);
      if (saved === null) {
        out.lost += 1;
        return;
      }
      out.stored += saved.stored;
      out.unmapped += saved.unmapped;
      out.outcomes[saved.outcome] = (out.outcomes[saved.outcome] ?? 0) + 1;
    } catch (error) {
      // The lease expires and the shipment is polled again; other shipments carry on.
      logFailure('Tracking poll save failed', error);
    }
  }

  /** One isolated carrier call; its connector-health outcome is recorded when a call started. */
  async poll(target: PollShipment): Promise<PollAttempt> {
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
    if (!call) return attemptOf('DEFERRED', FAILURE_CAP_MS);
    const started = Date.now();
    let attempt: PollAttempt;
    try {
      const checked = await this.isolation.run(key, async (signal) => {
        const result = checkResult(await call(signal), Date.now());
        if (result.kind === 'UNAVAILABLE') throw new ProviderUnavailable();
        return result;
      });
      attempt =
        checked.kind === 'EVENTS'
          ? { ...attemptOf('SUCCEEDED'), events: checked.events }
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
