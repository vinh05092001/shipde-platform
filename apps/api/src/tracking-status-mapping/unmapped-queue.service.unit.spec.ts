import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { type QueueRow, UnmappedQueueService } from './unmapped-queue.service';

const ACTOR = { userId: '11111111-2222-4333-8444-555555555555', sessionId: 'sid' };
const LONG = 'x'.repeat(101);

type Version = { id: string; carrierCode: string; version: string; effectiveFrom: Date };
type Entry = { versionId: string; rawStatus: string; canonicalStatus: string };

const row = (carrier: string, raw: string, lastSeen: string, reason = 'RAW_STATUS_NOT_MAPPED') =>
  ({
    carrier_code: carrier,
    raw_status: raw,
    first_seen_at: new Date('2026-12-01T00:00:00Z'),
    last_seen_at: new Date(lastSeen),
    seen_count: 3,
    last_reason: reason,
  }) as QueueRow;

/** A snapshot fake: platform admin by default; queue, versions and entries held in memory. */
function service(opts: { role?: string; merchant?: string | null } = {}) {
  const queue = [
    row('GHN', 'picked', '2026-12-04T08:00:00Z'),
    row('GHN', 'lost_in_hub', '2026-12-04T09:00:00Z'),
    row('GHN', LONG, '2026-12-04T07:00:00Z'),
    row('VIETTEL_POST', '505', '2026-12-04T10:00:00Z', 'NO_EFFECTIVE_VERSION'),
  ];
  const versions: Version[] = [
    { id: 'b', carrierCode: 'GHN', version: 'CAR-01', effectiveFrom: new Date('0001-01-01Z') },
    // A later publication that maps a queued status; one still in the future maps another.
    { id: 'n', carrierCode: 'GHN', version: 'GHN-2', effectiveFrom: new Date('2026-12-04T09:30Z') },
    { id: 'f', carrierCode: 'GHN', version: 'GHN-3', effectiveFrom: new Date('9000-01-01Z') },
  ];
  const entries: Entry[] = [
    { versionId: 'n', rawStatus: 'picked', canonicalStatus: 'PICKED' },
    { versionId: 'f', rawStatus: 'lost_in_hub', canonicalStatus: 'LOST' },
    { versionId: 'b', rawStatus: 'lost_in_hub', canonicalStatus: 'LOST' },
  ];
  const calls: { findMany?: unknown; entryKeys: string[][] } = { entryKeys: [] };
  const byCarrier = (where: { carrier_code?: string }) =>
    queue.filter((r) => !where.carrier_code || r.carrier_code === where.carrier_code);
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 'sid' }) },
    user: {
      findUnique: async () => ({
        role: opts.role ?? 'PLATFORM_ADMIN',
        status: 'active',
        merchant_id: opts.merchant ?? null,
      }),
    },
    trackingUnmappedStatus: {
      count: async ({ where }: { where: { carrier_code?: string } }) => byCarrier(where).length,
      findMany: async (args: { where: { carrier_code?: string }; skip: number; take: number }) => {
        calls.findMany = args;
        return byCarrier(args.where)
          .sort((a, b) => b.last_seen_at.getTime() - a.last_seen_at.getTime())
          .slice(args.skip, args.skip + args.take);
      },
    },
    trackingStatusMappingVersion: {
      findFirst: async ({
        where,
      }: {
        where: { carrierCode: string; effectiveFrom: { lte: Date } };
      }) =>
        versions
          .filter(
            (v) =>
              v.carrierCode === where.carrierCode &&
              v.effectiveFrom.getTime() <= where.effectiveFrom.lte.getTime()
          )
          .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null,
    },
    trackingStatusMapping: {
      findMany: async ({
        where,
      }: {
        where: { versionId: string; rawStatus: { in: string[] } };
      }) => {
        calls.entryKeys.push(where.rawStatus.in);
        return entries.filter(
          (e) => e.versionId === where.versionId && where.rawStatus.in.includes(e.rawStatus)
        );
      },
    },
  };
  const db = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  return { svc: new UnmappedQueueService(db as unknown as PrismaService), calls };
}

async function outcome(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    assert.ok(e instanceof HttpException, String(e));
    return `${e.getStatus()} ${(e.getResponse() as { error: { code: string } }).error.code}`;
  }
}

test('AC-TRK-03-13 the queue newest first, each row read through the version in force now', async () => {
  const { svc, calls } = service();
  const page = await svc.list(ACTOR, {});
  assert.equal(page.total, 4);
  assert.deepEqual(page.query, { carrierCode: null, page: 1, pageSize: 50 });
  assert.deepEqual(
    page.items.map((i) => [i.carrier_code, i.raw_status.slice(0, 12)]),
    [
      ['VIETTEL_POST', '505'],
      ['GHN', 'lost_in_hub'],
      ['GHN', 'picked'],
      ['GHN', LONG.slice(0, 12)],
    ]
  );
  const [vtp, lost, picked, long] = page.items;
  // A later publication maps `picked`: shown MAPPED with that version, the stored row unchanged.
  assert.equal(picked.current.disposition, 'MAPPED');
  assert.equal(picked.current.canonical_status, 'PICKED');
  assert.equal(picked.current.mapping_version, 'GHN-2');
  assert.equal(picked.last_reason, 'RAW_STATUS_NOT_MAPPED');
  assert.equal(picked.seen_count, 3);
  assert.equal(picked.last_seen_at, '2026-12-04T08:00:00.000Z');
  // An older version and a future one map `lost_in_hub`; neither is in force now (D4: no fallback).
  assert.equal(lost.current.disposition, 'UNMAPPED');
  assert.equal(lost.current.canonical_status, null);
  assert.equal(lost.current.reason, 'RAW_STATUS_NOT_MAPPED');
  assert.equal(long.current.reason, 'RAW_STATUS_NOT_MAPPED');
  assert.equal(long.raw_status, LONG);
  assert.equal(vtp.current.reason, 'NO_EFFECTIVE_VERSION');
  assert.equal(vtp.current.mapping_version, null);
  // Only the page's keys that can be keys are looked up, never the long one.
  assert.deepEqual(calls.entryKeys, [['lost_in_hub', 'picked']]);
  assert.deepEqual((calls.findMany as { orderBy: unknown }).orderBy, [
    { last_seen_at: 'desc' },
    { id: 'asc' },
  ]);
  assert.ok(!JSON.stringify(page).includes('merchant'));
});

test('AC-TRK-03-13 a carrier filter by alias, and paging', async () => {
  const { svc, calls } = service();
  const one = await svc.list(ACTOR, { carrier_code: 'VTP' });
  assert.equal(one.query.carrierCode, 'VIETTEL_POST');
  assert.deepEqual(
    one.items.map((i) => i.raw_status),
    ['505']
  );
  assert.equal(one.total, 1);
  const second = await svc.list(ACTOR, { carrier_code: 'GHN', page: '2', page_size: '2' });
  assert.equal(second.total, 3);
  assert.deepEqual(
    second.items.map((i) => i.raw_status),
    [LONG]
  );
  assert.equal((calls.findMany as { skip: number }).skip, 2);
  // No key on the page can be a key: no entry read at all.
  assert.deepEqual(calls.entryKeys, []);
});

test('AC-TRK-03-14 shop users are refused before the query is read; bad queries after', async () => {
  for (const opts of [
    { role: 'OWNER', merchant: 'm1' },
    { role: 'PLATFORM_ADMIN', merchant: 'm1' },
  ]) {
    // An invalid query from a non-operator still answers 403: nothing is learned about it.
    assert.equal(await outcome(service(opts).svc.list(ACTOR, { page: '0' })), '403 FORBIDDEN');
  }
  assert.equal(await outcome(service().svc.list(ACTOR, { page: '0' })), '400 VALIDATION_ERROR');
});
