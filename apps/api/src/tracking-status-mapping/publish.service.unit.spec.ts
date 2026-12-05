import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { PUBLISH_AUDIT_ACTION, StatusMappingPublishService } from './publish.service';

const ACTOR = { userId: '11111111-2222-4333-8444-555555555555', sessionId: 'sid' };
const CORRELATION = '7d0f5c1e-2b4a-4c8e-9f3d-1a2b3c4d5e6f';
const future = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

type Stored = { id: string; carrierCode: string; effectiveFrom: Date; version: string };

/** A transaction fake: platform admin by default, versions held in memory, audit rows captured. */
function service(
  opts: { role?: string; merchant?: string | null; uniqueViolation?: boolean } = {}
) {
  const versions: Stored[] = [
    // The CAR-01 baseline published by the migration (D13).
    { id: 'v0', carrierCode: 'GHN', effectiveFrom: new Date('0001-01-01T00:00:00Z'), version: 'B' },
  ];
  const audits: Record<string, unknown>[] = [];
  const created: unknown[] = [];
  const locks: string[] = [];
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      locks.push(strings.join('?') + JSON.stringify(values));
      return [];
    },
    deviceSession: { findFirst: async () => ({ id: 'sid' }) },
    user: {
      findUnique: async () => ({
        role: opts.role ?? 'PLATFORM_ADMIN',
        status: 'active',
        merchant_id: opts.merchant ?? null,
      }),
    },
    trackingStatusMappingVersion: {
      findFirst: async ({ where }: { where: { carrierCode: string } }) =>
        versions
          .filter((v) => v.carrierCode === where.carrierCode)
          .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] ?? null,
      create: async ({ data }: { data: Stored & { entries: unknown } }) => {
        if (opts.uniqueViolation) throw Object.assign(new Error('unique'), { code: 'P2002' });
        created.push(data);
        const id = `v${versions.length}`;
        versions.push({ ...data, id });
        return { id, createdAt: new Date('2026-12-04T00:00:00Z') };
      },
    },
    auditLog: { create: async ({ data }: { data: Record<string, unknown> }) => audits.push(data) },
  };
  const db = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  return {
    svc: new StatusMappingPublishService(db as unknown as PrismaService),
    audits,
    created,
    locks,
  };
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

const body = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    carrier_code: 'GHN',
    version: 'GHN-2',
    effective_from: future(1),
    source: 'GHN partner notice',
    evidence_ref: 'ticket 42',
    entries: [{ raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' }],
    ...over,
  });

test('AC-TRK-03-09: an operator publishes a version once, with one audit row', async () => {
  const { svc, audits, created, locks } = service();
  const start = future(1);
  const done = await svc.publish(ACTOR, body({ effective_from: start }), CORRELATION);
  assert.deepEqual(done, {
    id: 'v1',
    carrier_code: 'GHN',
    version: 'GHN-2',
    effective_from: start,
    source: 'GHN partner notice',
    evidence_ref: 'ticket 42',
    entries: [{ raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' }],
    created_at: '2026-12-04T00:00:00.000Z',
  });
  assert.equal(created.length, 1);
  assert.deepEqual(audits, [
    {
      merchant_id: null,
      user_id: ACTOR.userId,
      actor: ACTOR.userId,
      action: PUBLISH_AUDIT_ACTION,
      entity_type: 'TrackingStatusMappingVersion',
      entity_id: 'v1',
      new_value: {
        carrier_code: 'GHN',
        version: 'GHN-2',
        effective_from: start,
        source: 'GHN partner notice',
        evidence_ref: 'ticket 42',
        entry_count: 1,
      },
      reason: `correlation_id:${CORRELATION}`,
    },
  ]);
  // The operator row is held and the carrier's publications are serialized (D9, D11).
  assert.ok(locks[0].includes('FOR SHARE'));
  assert.ok(locks[1].includes('pg_advisory_xact_lock') && locks[1].includes('trk03-publish:GHN'));
  // The same start again, or one before the latest, is refused and nothing more is stored.
  assert.equal(
    await outcome(
      svc.publish(ACTOR, body({ version: 'GHN-3', effective_from: start }), CORRELATION)
    ),
    '409 MAPPING_VERSION_CONFLICT'
  );
  assert.equal(
    await outcome(
      svc.publish(ACTOR, body({ version: 'GHN-3', effective_from: future(2) }), CORRELATION)
    ),
    'ok'
  );
  assert.equal(
    await outcome(
      svc.publish(ACTOR, body({ version: 'GHN-4', effective_from: future(0.5) }), CORRELATION)
    ),
    '409 MAPPING_VERSION_CONFLICT'
  );
  assert.equal(created.length, 2);
  assert.equal(audits.length, 2);
});

test('AC-TRK-03-09: a repeated label (unique key) is the same 409 with nothing stored', async () => {
  const { svc, audits } = service({ uniqueViolation: true });
  assert.equal(
    await outcome(svc.publish(ACTOR, body(), CORRELATION)),
    '409 MAPPING_VERSION_CONFLICT'
  );
  assert.equal(audits.length, 0);
});

test('AC-TRK-03-09: an invalid body is refused whole; a non-operator learns nothing of it', async () => {
  const { svc, created, audits } = service();
  const bad = body({ entries: [{ raw_status: 'x', canonical_status: 'UNKNOWN' }] });
  assert.equal(await outcome(svc.publish(ACTOR, bad, CORRELATION)), '400 VALIDATION_ERROR');
  assert.equal(await outcome(svc.publish(ACTOR, null, CORRELATION)), '400 VALIDATION_ERROR');
  assert.deepEqual([created.length, audits.length], [0, 0]);
  // Authorization comes first: a shop owner, or an admin bound to a shop, gets 403 even for junk.
  for (const opts of [{ role: 'OWNER', merchant: 'm1' }, { merchant: 'm1' }]) {
    const other = service(opts);
    assert.equal(await outcome(other.svc.publish(ACTOR, 'junk', CORRELATION)), '403 FORBIDDEN');
    assert.equal(other.created.length, 0);
  }
});
