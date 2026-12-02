import { strict as assert } from 'node:assert';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';
import { importMappingSnapshot } from './mapping-import';
import { runCli } from './mapping-import-cli';
import { MappingSnapshotError, SNAPSHOT_FORMAT, sha256Hex } from './mapping-snapshot';

/** D9 lead time: a new version starts at least this long after the database clock. */
const LEAD_MS = 10 * 60_000;

interface StoredVersion {
  id: string;
  carrierCode: string;
  version: string;
  source: string;
  evidenceRef: string;
}

/**
 * In-memory stand-in for the transaction client: enough for the D9 decisions taken before and
 * around the write (UNCHANGED, the clock, the isolation level). Overlaps are covered by the
 * PostgreSQL spec; here the carrier has no other version.
 */
function fakePrisma(stored: StoredVersion[] = [], dbClock = new Date()) {
  const seen = { options: undefined as Record<string, unknown> | undefined, created: 0 };
  const tx = {
    $executeRaw: async () => 0,
    $queryRaw: async () => [{ now: dbClock }],
    carrierAddressMappingVersion: {
      findUnique: async (args: {
        where: { carrierCode_version: { carrierCode: string; version: string } };
      }) => {
        const key = args.where.carrierCode_version;
        return (
          stored.find((v) => v.carrierCode === key.carrierCode && v.version === key.version) ?? null
        );
      },
      findMany: async () => [],
      updateMany: async () => ({ count: 1 }),
      create: async () => {
        seen.created += 1;
      },
    },
    carrierAddressMapping: {
      createMany: async (args: { data: unknown[] }) => ({ count: args.data.length }),
    },
  };
  const prisma = {
    $transaction: async (
      fn: (t: typeof tx) => Promise<unknown>,
      options: Record<string, unknown>
    ) => {
      seen.options = options;
      return fn(tx);
    },
    $disconnect: async () => undefined,
  };
  return { prisma: prisma as unknown as PrismaClient, seen };
}

function snapshot(effectiveFrom: Date, version = 'GHN-UNIT-1') {
  const bytes = Buffer.from(
    JSON.stringify({
      format: SNAPSHOT_FORMAT,
      carrier_code: 'GHN',
      version,
      effective_from: effectiveFrom.toISOString(),
      effective_to: null,
      entries: [
        { level: 'PROVINCE', canonical_code: '79', carrier_identifier: 'P-79' },
        { level: 'WARD', canonical_code: '26740', carrier_identifier: 'W-26740' },
      ],
    })
  );
  return { bytes, sha256: sha256Hex(bytes) };
}

const codeOf = async (promise: Promise<unknown>) => {
  try {
    return ((await promise) as { status: string }).status;
  } catch (error) {
    return error instanceof MappingSnapshotError ? error.code : 'OTHER';
  }
};

const NOW = new Date('2026-12-10T00:00:00.000Z');

test('AC-ADR-02-08: the same carrier, label and checksum is UNCHANGED whatever the --source', async () => {
  const snap = snapshot(new Date(NOW.getTime() + 2 * LEAD_MS));
  const { prisma, seen } = fakePrisma([
    {
      id: 'v-1',
      carrierCode: 'GHN',
      version: 'GHN-UNIT-1',
      source: 'mirror-a',
      evidenceRef: `sha256:${snap.sha256}`,
    },
  ]);
  const outcome = await importMappingSnapshot(
    prisma,
    snap.bytes,
    { source: 'mirror-b', expectedSha256: snap.sha256 },
    NOW
  );
  assert.equal(outcome.status, 'UNCHANGED');
  assert.equal(outcome.versionId, 'v-1');
  assert.equal(seen.created, 0);
});

test('AC-ADR-02-08: a start inside the lead time is NOT_FUTURE, checked on the database clock', async () => {
  const at = (ms: number) => snapshot(new Date(NOW.getTime() + ms));
  const run = (ms: number, now?: Date) => {
    const snap = at(ms);
    const { prisma } = fakePrisma([], NOW);
    return codeOf(
      importMappingSnapshot(prisma, snap.bytes, { source: 's', expectedSha256: snap.sha256 }, now)
    );
  };
  assert.equal(await run(1, NOW), 'NOT_FUTURE');
  assert.equal(await run(LEAD_MS - 1, NOW), 'NOT_FUTURE');
  assert.equal(await run(LEAD_MS, NOW), 'IMPORTED');
  // Without an injected instant the database clock decides, not this host's wall clock.
  const dbFuture = new Date('2030-01-01T00:00:00.000Z');
  const snap = snapshot(new Date(dbFuture.getTime() + 1));
  const { prisma } = fakePrisma([], dbFuture);
  assert.equal(
    await codeOf(
      importMappingSnapshot(prisma, snap.bytes, { source: 's', expectedSha256: snap.sha256 })
    ),
    'NOT_FUTURE'
  );
});

test('AC-ADR-02-08: the import runs at READ COMMITTED so a queued import sees the one before it', async () => {
  const snap = snapshot(new Date(NOW.getTime() + 2 * LEAD_MS));
  const { prisma, seen } = fakePrisma();
  await importMappingSnapshot(
    prisma,
    snap.bytes,
    { source: 's', expectedSha256: snap.sha256 },
    NOW
  );
  assert.equal(seen.options?.isolationLevel, 'ReadCommitted');
});

test('AC-ADR-02-08: CLI output carries no snapshot content and survives a failed disconnect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adr02-cli-'));
  try {
    const snap = snapshot(new Date(Date.now() + 365 * 24 * 3_600_000), 'OPERATOR-PRIVATE-42');
    const path = join(dir, 'snap.json');
    writeFileSync(path, snap.bytes);
    const argv = ['import', '--file', path, '--sha256', snap.sha256, '--source', 'src@unit'];
    const lines: string[] = [];
    const out = { log: (l: string) => lines.push(l), error: (l: string) => lines.push(l) };

    const { prisma } = fakePrisma([], new Date());
    assert.equal(await runCli(argv, prisma, out), 0);
    assert.equal(lines.length, 1);
    assert.ok(!lines[0].includes('OPERATOR-PRIVATE-42'), lines[0]);
    const printed = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.deepEqual(Object.keys(printed).sort(), [
      'entryCount',
      'status',
      'superseded',
      'versionId',
    ]);
    assert.equal(printed.status, 'IMPORTED');
    assert.equal(printed.entryCount, 2);
    assert.equal(printed.superseded, false);

    // A committed import whose disconnect then fails still prints exactly one JSON record:
    // the import outcome plus the disconnect failure by class name only, never its message.
    class DriverError extends Error {}
    lines.length = 0;
    const failing = fakePrisma([], new Date()).prisma as unknown as Record<string, unknown>;
    failing.$disconnect = () => Promise.reject(new DriverError('postgres://user:secret@host/db'));
    assert.equal(await runCli(argv, failing as unknown as PrismaClient, out), 1);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.ok(!lines[0].includes('secret'), lines[0]);
    assert.ok(!lines[0].includes('OPERATOR-PRIVATE-42'), lines[0]);
    const combined = JSON.parse(lines[0]) as Record<string, unknown>;
    assert.equal(combined.status, 'IMPORTED');
    assert.equal(combined.entryCount, 2);
    assert.equal(combined.disconnect, 'FAILED');
    assert.equal(combined.disconnectError, 'DriverError');

    // A rejected import whose disconnect fails is still one record.
    lines.length = 0;
    const badArgv = ['import', '--file', path, '--sha256', '0'.repeat(64), '--source', 'src@unit'];
    const failing2 = fakePrisma([], new Date()).prisma as unknown as Record<string, unknown>;
    failing2.$disconnect = () => Promise.reject(new DriverError('postgres://user:secret@host/db'));
    assert.equal(await runCli(badArgv, failing2 as unknown as PrismaClient, out), 1);
    assert.equal(lines.length, 1, lines.join('\n'));
    assert.ok(!lines[0].includes('secret'), lines[0]);
    assert.deepEqual(JSON.parse(lines[0]), {
      status: 'REJECTED',
      code: 'CHECKSUM_MISMATCH',
      at: null,
      disconnect: 'FAILED',
      disconnectError: 'DriverError',
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
