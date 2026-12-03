import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { CarrierCallRecorder } from '../carrier-health/carrier-call-recorder';
import { CarrierIsolationService } from '../carrier-isolation/carrier-isolation.service';
import type { PrismaService } from '../prisma/prisma.service';
import { TrackingPoller, type PollShipment } from './tracking-poller';
import type { PollResult, PollTarget, TrackingSource } from './tracking-source';

/** Shared doubles of the FEAT-TRK-02 unit specs (a .spec.ts file, so never built into the API). */
export const MIN = 60_000;
const NOW = Date.now();
export const at = (minutesAgo: number) => new Date(NOW - minutesAgo * MIN);

type Track = (target: PollTarget, signal: AbortSignal) => Promise<PollResult>;

export function source(track: Track): TrackingSource & { calls: string[] } {
  const calls: string[] = [];
  return {
    carriers: ['GHN'],
    calls,
    track: (target, signal) => {
      calls.push(target.tracking_code);
      return track(target, signal);
    },
  };
}

export function recorder() {
  const health: { account_id: string; outcome: string }[] = [];
  const calls = {
    recordBestEffort: (event: { account_id: string; outcome: string }) => {
      health.push({ account_id: event.account_id, outcome: event.outcome });
      return Promise.resolve(true);
    },
  } as unknown as CarrierCallRecorder;
  return { calls, health };
}

export const shipment = (accountId: string, code: string): PollShipment => ({
  id: randomUUID(),
  merchant_id: randomUUID(),
  carrier_account_id: accountId,
  carrier_code: 'GHN',
  tracking_code: code,
  current_status: 'IN_TRANSIT',
  failures: 0,
  unmapped: 0,
});

/** Every bound value of a tagged query, nested Prisma.sql fragments included. */
const flat = (values: unknown[]): unknown[] =>
  values.flatMap((v) =>
    v && typeof v === 'object' && Array.isArray((v as { values?: unknown[] }).values)
      ? flat((v as { values: unknown[] }).values)
      : [v]
  );

type FakeOptions = {
  latest?: string | null;
  /** False when another run took the lease over before this one saves. */
  held?: boolean;
  /** Shipments whose carrier account belongs to another shop. */
  foreign?: Set<string>;
  /** Successive claims; the last batch repeats. */
  batches?: PollShipment[][];
};

/** A database double: claims the given shipments and records every event insert and schedule. */
export function fakeDb(rows: PollShipment[], options: FakeOptions = {}) {
  const inserts: { data: Record<string, unknown>[]; skipDuplicates: boolean }[] = [];
  const schedules: unknown[][] = [];
  const claims: unknown[][] = [];
  const batches = options.batches ?? [rows];
  const all = new Map(batches.flat().map((r) => [r.id, r]));
  const tx = {
    $queryRaw: () => Promise.resolve(options.held === false ? [] : [{ '?column?': 1 }]),
    shipmentEvent: {
      createMany: (args: { data: Record<string, unknown>[]; skipDuplicates: boolean }) => {
        inserts.push(args);
        return Promise.resolve({ count: args.data.length });
      },
      findFirst: () =>
        Promise.resolve(options.latest ? { normalized_status: options.latest } : null),
    },
    $executeRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
      schedules.push(flat(values));
      return Promise.resolve(1);
    },
  };
  const db = {
    $executeRaw: () => Promise.resolve(0),
    $queryRaw: (_strings: TemplateStringsArray, ...values: unknown[]) => {
      claims.push(flat(values));
      const batch = batches[Math.min(claims.length - 1, batches.length - 1)];
      return Promise.resolve(
        batch.map((r) => ({
          shipment_id: r.id,
          consecutive_failures: r.failures,
          last_unmapped: r.unmapped,
        }))
      );
    },
    shipment: {
      findMany: (args: { where: { id: { in: string[] } } }) =>
        Promise.resolve(
          args.where.id.in.map((id) => {
            const { failures: _f, unmapped: _u, ...row } = all.get(id)!;
            const owner = options.foreign?.has(id) ? randomUUID() : row.merchant_id;
            return {
              ...row,
              carrier_account: { merchant_id: owner, carrier_code: row.carrier_code },
            };
          })
        ),
    },
    $transaction: (run: (t: typeof tx) => unknown) => run(tx),
  };
  return { db: db as unknown as PrismaService, inserts, schedules, claims };
}

export function poller(src: TrackingSource, db: PrismaService, policy = {}) {
  const { calls, health } = recorder();
  const isolation = new CarrierIsolationService(policy);
  return { poller: new TrackingPoller(db, isolation, calls, src), health };
}
