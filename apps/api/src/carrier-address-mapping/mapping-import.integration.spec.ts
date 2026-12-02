import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import { readResolution } from './carrier-address-mapping.service';
import { importMappingSnapshot } from './mapping-import';
import { MappingSnapshotError, SNAPSHOT_FORMAT, sha256Hex } from './mapping-snapshot';

const MIGRATION =
  '../../../../prisma/migrations/20261202150000_feat_adr_02_carrier_address_mappings/migration.sql';
const DAY = 86_400_000;

test('AC-ADR-02-08: snapshot import against PostgreSQL', async (t) => {
  // DATABASE_URL first; the CI runner's own database only when GITHUB_ACTIONS is 'true'
  // (CI copies .env.example and does not export DATABASE_URL). Never on CI=1 alone; else fail fast.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), '[FAIL_CLOSED] Inject DATABASE_URL for a test database');
  const parsedUrl = new URL(url);
  assert.ok(
    /^postgres(ql)?:$/.test(parsedUrl.protocol) &&
      parsedUrl.hostname &&
      parsedUrl.pathname.length > 1,
    '[FAIL_CLOSED] DATABASE_URL must name a PostgreSQL host and database'
  );
  // Imports end open versions, so the spec runs in its own schema built from the A1 migration:
  // the shared tables, other runs and live resolutions never see its versions.
  const schema = `adr02_import_it_${randomUUID().slice(0, 8)}`;
  const admin = new PrismaClient({ datasources: { db: { url } } });
  const statements = readFileSync(join(__dirname, MIGRATION), 'utf8')
    .split(/;\s*$/m)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
  await admin.$executeRaw(Prisma.raw(`CREATE SCHEMA "${schema}"`));
  const isolated = new URL(url);
  isolated.searchParams.set('schema', schema);
  const prisma = new PrismaClient({ datasources: { db: { url: isolated.toString() } } });
  t.after(async () => {
    try {
      await prisma.$disconnect();
    } finally {
      await admin.$executeRaw(Prisma.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
      await admin.$disconnect();
    }
  });
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.raw(`SET LOCAL search_path TO "${schema}"`));
    // The carrier enum belongs to an earlier migration; the per-run schema needs its own copy.
    await tx.$executeRaw(
      Prisma.raw(`CREATE TYPE "CarrierCodeEnum" AS ENUM ('GHN', 'GHTK', 'VIETTEL_POST', 'JT')`)
    );
    for (const statement of statements) await tx.$executeRaw(Prisma.raw(statement));
  });

  const now = new Date(Math.floor(Date.now() / 1000) * 1000);
  const at = (days: number) => new Date(now.getTime() + days * DAY);
  const snapshot = (version: string, from: number, to: number | null, identifier = 'P-79') => {
    const bytes = Buffer.from(
      JSON.stringify({
        format: SNAPSHOT_FORMAT,
        carrier_code: 'GHN',
        version,
        effective_from: at(from).toISOString(),
        effective_to: to === null ? null : at(to).toISOString(),
        entries: [
          { level: 'PROVINCE', canonical_code: '79', carrier_identifier: identifier },
          { level: 'WARD', canonical_code: '26740', carrier_identifier: `W-${version}` },
        ],
      })
    );
    return {
      bytes,
      provenance: { source: 'ghn-master-data@it', expectedSha256: sha256Hex(bytes) },
    };
  };
  const run = (snap: ReturnType<typeof snapshot>, client: PrismaClient = prisma) =>
    importMappingSnapshot(client, snap.bytes, snap.provenance, now);
  const rejects = (promise: Promise<unknown>, code: string) =>
    assert.rejects(
      promise,
      (error) => error instanceof MappingSnapshotError && error.code === code
    );
  const resolve = (days: number) =>
    readResolution(prisma, {
      carrierCode: 'GHN',
      province: '79',
      district: null,
      ward: '26740',
      at: at(days),
    });
  const versions = async () =>
    (
      await prisma.carrierAddressMappingVersion.findMany({
        orderBy: { effectiveFrom: 'asc' },
        select: { version: true, effectiveFrom: true, effectiveTo: true },
      })
    ).map(
      (v) => `${v.version}:${v.effectiveFrom.toISOString()}..${v.effectiveTo?.toISOString() ?? ''}`
    );

  // A valid snapshot becomes a version with source and checksum evidence, and resolves.
  const v1 = snapshot('GHN-V1', 10, null);
  const first = await run(v1);
  assert.equal(first.status, 'IMPORTED');
  assert.equal(first.entryCount, 2);
  const row = await prisma.carrierAddressMappingVersion.findUniqueOrThrow({
    where: { id: first.versionId },
  });
  assert.equal(row.source, 'ghn-master-data@it');
  assert.equal(row.evidenceRef, `sha256:${v1.provenance.expectedSha256}`);
  const mapped = await resolve(10);
  assert.equal(mapped.status, 'MAPPED');
  assert.equal(mapped.mapping_version, 'GHN-V1');

  // The same file is UNCHANGED; the label with other content is VERSION_EXISTS.
  assert.equal((await run(v1)).status, 'UNCHANGED');
  const elsewhere = { ...v1.provenance, source: 'ghn-mirror@it' };
  assert.equal((await importMappingSnapshot(prisma, v1.bytes, elsewhere, now)).status, 'UNCHANGED');
  await rejects(run(snapshot('GHN-V1', 30, null, 'P-other')), 'VERSION_EXISTS');

  // Rejected whole, nothing written: checksum, malformed row, duplicate, past start, overlap.
  const before = await versions();
  const mismatch = snapshot('GHN-BAD-1', 40, null);
  await rejects(
    importMappingSnapshot(
      prisma,
      mismatch.bytes,
      { ...mismatch.provenance, expectedSha256: '0'.repeat(64) },
      now
    ),
    'CHECKSUM_MISMATCH'
  );
  const edited = (version: string, edit: (doc: Record<string, unknown[]>) => void) => {
    const doc = JSON.parse(snapshot(version, 40, null).bytes.toString()) as Record<
      string,
      unknown[]
    >;
    edit(doc);
    const bytes = Buffer.from(JSON.stringify(doc));
    return {
      bytes,
      provenance: { source: 'ghn-master-data@it', expectedSha256: sha256Hex(bytes) },
    };
  };
  await rejects(
    run(edited('GHN-BAD-2', (d) => d.entries.push({ level: 'WARD' }))),
    'MALFORMED_ROW'
  );
  await rejects(run(edited('GHN-BAD-3', (d) => d.entries.push(d.entries[1]))), 'DUPLICATE_CODE');
  await rejects(run(snapshot('GHN-PAST', -1, null)), 'NOT_FUTURE');
  // Inside the lead time, on the injected instant and on the database clock (D9).
  const soon = snapshot('GHN-SOON', 0.0005, null);
  await rejects(run(soon), 'NOT_FUTURE');
  await rejects(importMappingSnapshot(prisma, soon.bytes, soon.provenance), 'NOT_FUTURE');
  await rejects(run(snapshot('GHN-INSIDE', 5, 12)), 'OVERLAPPING_RANGE');
  await rejects(run(snapshot('GHN-SAME-START', 10, 20)), 'OVERLAPPING_RANGE');
  assert.deepEqual(await versions(), before);
  assert.deepEqual(await resolve(10), mapped);

  // A failure while writing entries rolls back the version and the predecessor's new end.
  const failing = prisma.$extends({
    query: {
      carrierAddressMapping: {
        createMany: () => Promise.reject(new Error('injected')),
      },
    },
  }) as unknown as PrismaClient;
  await assert.rejects(run(snapshot('GHN-V2', 20, null), failing), /injected/);
  assert.deepEqual(await versions(), before);

  // A later start ends the open version there; the boundary belongs to the new version.
  const second = await run(snapshot('GHN-V2', 20, null, 'P-79-v2'));
  assert.equal(second.superseded, 'GHN-V1');
  assert.equal((await resolve(19)).mapping_version, 'GHN-V1');
  const boundary = await resolve(20);
  assert.equal(boundary.mapping_version, 'GHN-V2');
  assert.equal(boundary.status, 'MAPPED');
  // A closed version that only touches a boundary fits a gap; one spanning two versions does not.
  assert.equal((await run(snapshot('GHN-V0', 2, 10))).status, 'IMPORTED');
  await rejects(run(snapshot('GHN-SPAN', 15, 25)), 'OVERLAPPING_RANGE');
  assert.deepEqual(await versions(), [
    `GHN-V0:${at(2).toISOString()}..${at(10).toISOString()}`,
    `GHN-V1:${at(10).toISOString()}..${at(20).toISOString()}`,
    `GHN-V2:${at(20).toISOString()}..`,
  ]);
  assert.equal((await resolve(1)).status, 'NOT_MAPPED');
});
