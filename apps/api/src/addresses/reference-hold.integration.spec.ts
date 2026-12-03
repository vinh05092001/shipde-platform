import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { isDeadlockOrSerializationError } from '../rbac/rbac.service';
import { sha256Hex } from './reference-dataset';
import {
  activateReferenceVersion,
  importReferenceDataset,
  type ImportOutcome,
} from './reference-import';
import { AddressReferenceStore } from './reference-store';

/**
 * FEAT-ADR-01 A2 review round 4 (D15.3) against PostgreSQL: the version a write matches against
 * stays held until it commits, also when an activation committed while the write waited.
 */
const MIGRATION =
  '../../../../prisma/migrations/20261202180000_feat_adr_01_reference_versions/migration.sql';
const fixture = readFileSync(join(__dirname, 'fixtures', 'vn-units-two-tier.fixture.json'), 'utf8');
const TX = { maxWait: 10_000, timeout: 30_000 } as const;

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test('D15.3: the exact version used for matching is held to commit (PostgreSQL)', async (t) => {
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  // Activations happen here, so the spec runs in its own schema built from the A3 migration.
  const run = randomUUID().slice(0, 8);
  const schema = `adr_ref_hold_${run}`;
  const admin = new PrismaClient({ datasources: { db: { url } } });
  await admin.$executeRaw(Prisma.raw(`CREATE SCHEMA "${schema}"`));
  const isolated = new URL(url);
  isolated.searchParams.set('schema', schema);
  isolated.searchParams.set('connection_limit', '6');
  const prisma = new PrismaClient({ datasources: { db: { url: isolated.toString() } } });
  t.after(async () => {
    await prisma.$disconnect();
    await admin.$executeRaw(Prisma.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
    await admin.$disconnect();
  });
  const migration = readFileSync(join(__dirname, MIGRATION), 'utf8')
    .split(/;\s*$/m)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.raw(`SET LOCAL search_path TO "${schema}"`));
    for (const statement of migration) await tx.$executeRaw(Prisma.raw(statement));
  });

  const versions: ImportOutcome[] = [];
  for (const tag of ['v1', 'v2', 'v3']) {
    const bytes = Buffer.from(JSON.stringify({ ...JSON.parse(fixture), run: `${run}-${tag}` }));
    const sha256 = sha256Hex(bytes);
    versions.push(
      await importReferenceDataset(prisma, bytes, {
        source: 'thanglequoc/vietnamese-provinces-database@fixture',
        datasetVersion: `hold-${run}-${tag}`,
        expectedSha256: sha256,
        importer: 'integration-spec',
      })
    );
  }
  const [v1, v2, v3] = versions as [ImportOutcome, ImportOutcome, ImportOutcome];
  const store = new AddressReferenceStore(prisma as unknown as PrismaService);
  const pid = (tx: Prisma.TransactionClient) =>
    tx.$queryRaw<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`.then(([row]) => row.pid);
  /** Waits until `count` sessions are blocked by `holder`'s locks. */
  async function blocks(holder: number, count = 1) {
    for (let i = 0; i < 400; i++) {
      const [row] = await admin.$queryRaw<{ n: number }[]>`
        SELECT count(*)::int AS n FROM pg_stat_activity
        WHERE ${holder}::int = ANY(pg_blocking_pids(pid))`;
      if (row.n >= count) return;
      await sleep(25);
    }
    throw new Error(`no session waited for ${holder}`);
  }
  /**
   * An activation `from` -> `to` (the importer's two updates), held open until `commit` resolves;
   * `locked` gets its backend pid once both rows are written.
   */
  function activation(
    from: string,
    to: string,
    commit: Promise<void>,
    locked: (p: number) => void = () => {}
  ) {
    return prisma.$transaction(async (tx) => {
      const own = await pid(tx);
      await tx.$executeRaw`UPDATE address_reference_versions SET status = 'INACTIVE'
        WHERE id = ${from}::uuid`;
      await tx.$executeRaw`UPDATE address_reference_versions SET status = 'ACTIVE'
        WHERE id = ${to}::uuid`;
      locked(own);
      await commit;
    }, TX);
  }
  const events: string[] = [];

  for (const isolation of ['ReadCommitted', 'RepeatableRead'] as const) {
    await activateReferenceVersion(prisma, v1.label);
    const next = isolation === 'ReadCommitted' ? v2.versionId : v3.versionId;
    // A1 locks V1's row (V1 -> next) and stays open while the write's locking read waits.
    const a1Commit = deferred();
    let a1Pid = 0;
    const a1 = activation(v1.versionId, next, a1Commit.promise, (p) => {
      a1Pid = p;
    });
    while (!a1Pid) await sleep(10);
    const wCommit = deferred();
    let wPid = 0;
    const held = deferred();
    let heldLabel = '';
    const write = prisma.$transaction(
      async (tx) => {
        wPid = await pid(tx);
        heldLabel = (await store.held(tx)).version;
        held.resolve();
        await wCommit.promise;
        events.push('W:commit');
      },
      { ...TX, isolationLevel: isolation }
    );
    await blocks(a1Pid);
    a1Commit.resolve();
    await a1;

    if (isolation === 'RepeatableRead') {
      // The snapshot predates the activation: the locking read fails as 40001 (snapshot retry).
      wCommit.resolve();
      await assert.rejects(write, (error: unknown) => isDeadlockOrSerializationError(error));
      continue;
    }
    await held.promise;
    assert.equal(heldLabel, v2.label, 'the write holds the version activated during its wait');
    // A2 (V2 -> V3) must wait for the write: the share lock on V2 is held to commit.
    const a2 = activation(v2.versionId, v3.versionId, Promise.resolve()).then(() =>
      events.push('A2:commit')
    );
    await blocks(wPid);
    wCommit.resolve();
    await write;
    await a2;
    assert.deepEqual(events, ['W:commit', 'A2:commit']);
  }

  // Round 5 (D15.3): V1 -> V2 commits while the write waits on V1, and a rollback V2 -> V1 that
  // queued on V2 behind A1 writes V2 first. The write then locks V1 (now INACTIVE) and waits for V2.
  // Its share lock on V1 was taken in a savepoint it rolled back, so the rollback's UPDATE of V1
  // does not wait for it: no deadlock, and the write ends up holding V1.
  await activateReferenceVersion(prisma, v1.label);
  const a1Commit = deferred();
  let a1Pid = 0;
  const a1 = activation(v1.versionId, v2.versionId, a1Commit.promise, (p) => {
    a1Pid = p;
  });
  while (!a1Pid) await sleep(10);
  const write = prisma.$transaction(async (tx) => (await store.held(tx)).version, TX);
  await blocks(a1Pid);
  let rPid = 0;
  const rollback = prisma.$transaction(async (tx) => {
    rPid = await pid(tx);
    await tx.$executeRaw`UPDATE address_reference_versions SET status = 'INACTIVE'
      WHERE id = ${v2.versionId}::uuid`;
    await blocks(rPid); // the write, holding V1 as of round 4, now waits for V2
    // Fails as a lock timeout (55P03) if the write still held V1, before the deadlock detector.
    await tx.$executeRaw`SET LOCAL lock_timeout = '500ms'`;
    await tx.$executeRaw`UPDATE address_reference_versions SET status = 'ACTIVE'
      WHERE id = ${v1.versionId}::uuid`;
    events.push('R:commit');
  }, TX);
  await blocks(a1Pid, 2); // the write on V1 and the rollback on V2 both queue behind A1
  a1Commit.resolve();
  await a1;
  await rollback; // a deadlock would abort one of the two with 40P01
  assert.equal(await write, v1.label, 'the write holds the version the rollback activated');
  assert.equal(events.at(-1), 'R:commit');
});
