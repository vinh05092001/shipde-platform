import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  CarrierIsolationError,
  CircuitSnapshot,
  CircuitState,
  DEFAULT_ISOLATION_POLICY,
  ISOLATION_CLOCK,
  ISOLATION_POLICY,
  IsolationKey,
  IsolationPolicy,
} from './isolation-policy';

interface Entry {
  merchantId: string;
  accountId: string;
  capability: string;
  failures: number;
  openUntil: number | null;
  probing: boolean;
  inFlight: number;
}

export interface RunOptions {
  /** False for answers that prove the provider is up (validation, business rejection). */
  isFailure?: (err: unknown) => boolean;
}

const countAll = () => true;

/**
 * FEAT-CAR-08 A1. Adapters wrap every outbound carrier call in run(). State is per process and
 * per (merchant, account, capability) key, so one key's open circuit or full bulkhead never
 * refuses another key's call (D1, D2).
 */
@Injectable()
export class CarrierIsolationService {
  private readonly entries = new Map<string, Entry>();
  private readonly policy: IsolationPolicy;
  private readonly now: () => number;

  constructor(
    @Optional() @Inject(ISOLATION_POLICY) policy?: Partial<IsolationPolicy>,
    @Optional() @Inject(ISOLATION_CLOCK) clock?: () => number
  ) {
    this.policy = { ...DEFAULT_ISOLATION_POLICY, ...policy };
    this.now = clock ?? Date.now;
  }

  async run<T>(
    key: IsolationKey,
    call: (signal: AbortSignal) => Promise<T>,
    options: RunOptions = {}
  ): Promise<T> {
    const id = keyOf(key);
    const entry = this.entries.get(id) ?? this.create(id, key);
    const state = this.stateOf(entry);
    if (state === 'OPEN' || (state === 'HALF_OPEN' && entry.probing)) {
      throw new CarrierIsolationError('CIRCUIT_OPEN', this.retryAfter(entry));
    }
    if (entry.inFlight >= this.policy.maxConcurrent) {
      throw new CarrierIsolationError('BULKHEAD_FULL');
    }
    const probe = state === 'HALF_OPEN';
    entry.probing ||= probe;
    entry.inFlight += 1;
    const controller = new AbortController();
    const task = Promise.resolve().then(() => call(controller.signal));
    const release = () => {
      entry.inFlight -= 1;
      this.prune(id, entry);
    };
    try {
      const value = await this.withTimeout(task, controller);
      this.record(id, entry, false);
      return value;
    } catch (err) {
      const counted = err instanceof CarrierIsolationError || (options.isFailure ?? countAll)(err);
      this.record(id, entry, counted);
      throw err;
    } finally {
      if (probe) entry.probing = false;
      // D4: after a timeout the slot stays held until the provider call itself settles.
      if (controller.signal.aborted) void task.then(release, release);
      else release();
    }
  }

  /** Non-closed or busy circuits of the given accounts, for read models; never other tenants. */
  snapshot(merchantId: string, accountIds: readonly string[]): CircuitSnapshot[] {
    const accounts = new Set(accountIds.map((a) => a.toLowerCase()));
    const out: CircuitSnapshot[] = [];
    for (const e of this.entries.values()) {
      if (e.merchantId !== merchantId || !accounts.has(e.accountId)) continue;
      const state = this.stateOf(e);
      out.push({
        accountId: e.accountId,
        capability: e.capability,
        state,
        consecutiveFailures: e.failures,
        inFlight: e.inFlight,
        retryAfterMs: state === 'OPEN' ? this.retryAfter(e) : null,
      });
    }
    return out.sort((a, b) => a.capability.localeCompare(b.capability));
  }

  private create(id: string, key: IsolationKey): Entry {
    const entry: Entry = {
      merchantId: key.merchantId,
      accountId: key.accountId.toLowerCase(),
      capability: key.capability,
      failures: 0,
      openUntil: null,
      probing: false,
      inFlight: 0,
    };
    this.entries.set(id, entry);
    return entry;
  }

  private stateOf(e: Entry): CircuitState {
    if (e.openUntil === null) return 'CLOSED';
    return this.now() < e.openUntil ? 'OPEN' : 'HALF_OPEN';
  }

  private retryAfter(e: Entry): number {
    return e.openUntil === null ? 0 : Math.max(0, e.openUntil - this.now());
  }

  private record(id: string, e: Entry, failed: boolean): void {
    if (!failed) {
      e.failures = 0;
      e.openUntil = null;
    } else {
      e.failures += 1;
      // A failed half-open probe reopens at once; a closed circuit opens at the threshold.
      if (e.openUntil !== null || e.failures >= this.policy.failureThreshold) {
        e.openUntil = this.now() + this.policy.openMs;
      }
    }
    this.prune(id, e);
  }

  /** Idle healthy keys are dropped so memory tracks only troubled or busy accounts. */
  private prune(id: string, e: Entry): void {
    if (e.inFlight === 0 && e.failures === 0 && e.openUntil === null && !e.probing) {
      if (this.entries.get(id) === e) this.entries.delete(id);
    }
  }

  private async withTimeout<T>(task: Promise<T>, controller: AbortController): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new CarrierIsolationError('TIMEOUT'));
      }, this.policy.timeoutMs);
    });
    try {
      return await Promise.race([task, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

function keyOf(key: IsolationKey): string {
  return JSON.stringify([key.merchantId, key.accountId.toLowerCase(), key.capability]);
}
