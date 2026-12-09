import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import {
  DEFAULT_TRACKING_POLL,
  TRACKING_POLL_INTERVAL_MS,
  validateConfig,
  type TrackingPollConfig,
} from '@shipde/config';
import { fakeDb, poller, shipment, source } from './tracking-poll.support.spec';
import { POLL_CAPABILITY } from './tracking-poller';
import type { TrackingSource, PollResult } from './tracking-source';
import type { PollShipment } from './poll-store';

class Clock {
  time = 0;
  private timers: { at: number; resolve: () => void }[] = [];
  now = () => this.time;
  sleep = (ms: number) =>
    new Promise<void>((resolve) => this.timers.push({ at: this.time + ms, resolve }));

  async finish<T>(task: Promise<T>) {
    let finished = false;
    void task.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      }
    );
    while (!finished) {
      await new Promise((resolve) => setImmediate(resolve));
      if (finished) break;
      this.timers.sort((a, b) => a.at - b.at);
      const next = this.timers.shift();
      assert.ok(next, 'gateway or scheduler is waiting without a timer');
      this.time = next.at;
      next.resolve();
    }
    return task;
  }
}

function backlog(count: number, carrier: PollShipment['carrier_code'] = 'GHN') {
  return Array.from({ length: count }, (_, i) => ({
    ...shipment(randomUUID(), String(i)),
    carrier_code: carrier,
  }));
}

async function run(
  rows: PollShipment[],
  config: Partial<TrackingPollConfig>,
  track: (row: Parameters<TrackingSource['track']>[0], clock: Clock) => Promise<PollResult>
) {
  const clock = new Clock();
  const fake = fakeDb(rows, { now: clock.now });
  const gateway: TrackingSource = {
    carriers: [...new Set(rows.map((row) => row.carrier_code))],
    track: (row) => track(row, clock),
  };
  const engine = poller(gateway, fake.db, {}, config, clock).poller;
  const logs: string[] = [];
  const info = console.info;
  console.info = (line) => logs.push(line);
  try {
    const result = await clock.finish(engine.run());
    assert.equal(logs.length, 1);
    const { runId, ...metrics } = JSON.parse(logs[0]).metadata;
    assert.equal(runId, result.runId);
    return { result, fake, metrics, clock };
  } finally {
    console.info = info;
  }
}

const ok = (): PollResult => ({ kind: 'EVENTS', events: [] });

test('one millisecond left after taking a permit yields the shipment with its failure history', async () => {
  const clock = new Clock();
  const row = { ...shipment(randomUUID(), 'LATE'), failures: 3 };
  const fake = fakeDb([row], {
    now: clock.now,
    onPermitTaken: () => {
      clock.time = 4999;
    },
  });
  const gateway = source(
    (_target, signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve(ok())))
  );
  const {
    poller: engine,
    health,
    isolation,
  } = poller(
    gateway,
    fake.db,
    { failureThreshold: 1, timeoutMs: 2000 },
    { TRACKING_POLL_RUN_BUDGET_MS: 5000 },
    clock
  );
  const result = await engine.run();
  assert.deepEqual(result.outcomes, {});
  assert.deepEqual(gateway.calls, []);
  assert.deepEqual(fake.yielded, [row.id]);
  assert.deepEqual(fake.schedules, []);
  assert.deepEqual(health, []);
  assert.deepEqual(isolation.snapshot(row.merchant_id, [row.carrier_account_id]), []);
});

for (const phase of ['permit acquisition', 'isolation dispatch'] as const) {
  test(`a deadline reached during ${phase} leaves the half-open probe available`, async () => {
    const clock = new Clock();
    const row = shipment(randomUUID(), 'PROBE');
    const fake = fakeDb([row], {
      now: clock.now,
      onPermitTaken: () => {
        if (phase === 'permit acquisition') clock.time += 5000;
      },
    });
    const gateway = source(async () => ok());
    const {
      poller: engine,
      health,
      isolation,
    } = poller(
      gateway,
      fake.db,
      { failureThreshold: 1, openMs: 100, timeoutMs: 2000 },
      { TRACKING_POLL_RUN_BUDGET_MS: 5000 },
      clock
    );
    const key = {
      merchantId: row.merchant_id,
      accountId: row.carrier_account_id,
      capability: POLL_CAPABILITY,
    };
    await assert.rejects(
      isolation.run(key, async () => {
        throw new Error('carrier unavailable');
      })
    );
    clock.time += 100;
    const before = isolation.snapshot(key.merchantId, [key.accountId]);
    assert.equal(before[0].state, 'HALF_OPEN');
    if (phase === 'isolation dispatch') {
      const run = isolation.run.bind(isolation);
      isolation.run = (key, call, options) => {
        const task = run(key, call, options);
        clock.time += 5000; // The isolated callback is queued and has yet to dispatch.
        return task;
      };
    }
    await engine.run();
    assert.deepEqual(isolation.snapshot(key.merchantId, [key.accountId]), before);
    assert.deepEqual(gateway.calls, []);
    assert.deepEqual(fake.yielded, [row.id]);
    assert.deepEqual(health, []);
  });
}

test('one scheduled run drains enough batches for 10,000 shipments/hour with default limits', async () => {
  const n = Math.ceil((10000 * TRACKING_POLL_INTERVAL_MS) / 3600000);
  const { metrics, fake, clock } = await run(backlog(n), {}, async (_, time) => {
    await time.sleep(100);
    return ok();
  });
  assert.deepEqual(metrics, { claimed: n, polled: n, deferred: 0, remainingDue: 0 });
  assert.equal(fake.claims.length, Math.ceil(n / DEFAULT_TRACKING_POLL.TRACKING_POLL_BATCH_SIZE));
  assert.ok(clock.now() < DEFAULT_TRACKING_POLL.TRACKING_POLL_RUN_BUDGET_MS);
});

test('batch and time ceilings yield the exact remaining backlog without changing shipment history', async () => {
  const rows = backlog(8);
  const capped = await run(
    rows,
    { TRACKING_POLL_BATCH_SIZE: 2, TRACKING_POLL_MAX_BATCHES: 2 },
    async () => ok()
  );
  assert.deepEqual(capped.metrics, { claimed: 4, polled: 4, deferred: 0, remainingDue: 4 });
  const timed = await run(
    rows,
    {
      TRACKING_POLL_BATCH_SIZE: 2,
      TRACKING_POLL_CARRIER_RPS: 2,
      TRACKING_POLL_CARRIER_CONCURRENCY: 1,
      // The default 10 s call timeout and 1 s save margin allow starts through t = 1000.
      TRACKING_POLL_RUN_BUDGET_MS: 12_000,
    },
    async () => ok()
  );
  assert.deepEqual(timed.metrics, { claimed: 4, polled: 3, deferred: 1, remainingDue: 5 });
  assert.equal(timed.clock.now(), 1000);
  assert.deepEqual(timed.fake.yielded, [rows[3].id]);
  assert.equal(timed.fake.schedules.length, 3);
});

test('each carrier respects its own concurrency and rolling one-second budget across batch boundaries', async () => {
  const starts = new Map<string, number[]>();
  const active = new Map<string, number>();
  let peak = 0;
  const rows = [...backlog(12), ...backlog(12, 'GHTK')];
  const { metrics } = await run(
    rows,
    {
      TRACKING_POLL_BATCH_SIZE: 4,
      TRACKING_POLL_CARRIER_RPS: 3,
      TRACKING_POLL_CARRIER_CONCURRENCY: 2,
    },
    async ({ carrier_code: c }, clock) => {
      const calls = starts.get(c) ?? [];
      calls.push(clock.now());
      starts.set(c, calls);
      active.set(c, (active.get(c) ?? 0) + 1);
      peak = Math.max(peak, active.get(c)!);
      await clock.sleep(100);
      active.set(c, active.get(c)! - 1);
      return ok();
    }
  );
  assert.equal(peak, 2);
  assert.equal(metrics.polled, 24);
  for (const calls of starts.values()) {
    assert.equal(calls.length, 12);
    for (let i = 3; i < calls.length; i++) assert.ok(calls[i] - calls[i - 3] >= 1000);
  }
});

for (const failure of [
  { kind: 'RATE_LIMITED' },
  { kind: 'UNAVAILABLE', serverError: true },
] as const) {
  test(`slow carrier answering ${failure.kind} stops alone while a second carrier drains later batches`, async () => {
    const rows = [...backlog(6), ...backlog(6, 'GHTK')];
    const fastStarts: number[] = [];
    const { metrics, result } = await run(
      rows,
      {
        TRACKING_POLL_BATCH_SIZE: 2,
        TRACKING_POLL_CARRIER_CONCURRENCY: 1,
        TRACKING_POLL_CARRIER_RPS: 10,
      },
      async ({ carrier_code }, clock) => {
        if (carrier_code === 'GHN') {
          await clock.sleep(2000);
          return failure;
        }
        fastStarts.push(clock.now());
        return ok();
      }
    );
    assert.deepEqual(result.outcomes, { SUCCEEDED: 6, [failure.kind]: 1 });
    assert.deepEqual(metrics, { claimed: 8, polled: 7, deferred: 1, remainingDue: 5 });
    assert.ok(fastStarts[5] < 2000);
  });
}

test('throughput configuration rejects invalid values and uses deployment defaults when omitted', () => {
  const env = {
    NODE_ENV: 'test',
    DATABASE_URL: 'postgresql://db.test/example',
    S3_ACCESS_KEY: 'fixture',
    S3_SECRET_KEY: 'fixture',
  };
  for (const [name, value] of Object.entries(DEFAULT_TRACKING_POLL)) {
    assert.equal(validateConfig(env)[name as keyof TrackingPollConfig], value);
    for (const bad of ['0', '1.5', '-1', '9999999', 'NaN']) {
      assert.throws(() => validateConfig({ ...env, [name]: bad }), new RegExp(name));
    }
    assert.equal(validateConfig({ ...env, [name]: '1' })[name as keyof TrackingPollConfig], 1);
  }
  assert.throws(
    () =>
      validateConfig({ ...env, TRACKING_POLL_RUN_BUDGET_MS: String(TRACKING_POLL_INTERVAL_MS) }),
    /TRACKING_POLL_RUN_BUDGET_MS/
  );
});
