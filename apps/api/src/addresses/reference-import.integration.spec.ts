import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { Prisma, PrismaClient } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';
import { ReferenceDatasetError, sha256Hex } from './reference-dataset';
import { activateReferenceVersion, importReferenceDataset } from './reference-import';
import { AddressReferenceStore } from './reference-store';

const MIGRATION =
  '../../../../prisma/migrations/20261202180000_feat_adr_01_reference_versions/migration.sql';

const fixture = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'vn-units-two-tier.fixture.json'), 'utf8')
) as { provinces: Record<string, string>[]; wards: Record<string, string>[] };

/** A per-run copy of the fixture: the extra `run` field is ignored but makes the hash unique. */
function release(edit?: (doc: typeof fixture) => void) {
  const doc = structuredClone(fixture);
  edit?.(doc);
  const bytes = Buffer.from(JSON.stringify({ ...doc, run: randomUUID() }));
  return { bytes, sha256: sha256Hex(bytes) };
}

test('AC-ADR-01-11: dataset import against PostgreSQL', async (t) => {
  // CI copies .env.example without exporting DATABASE_URL; anywhere else a URL must be injected.
  const url =
    process.env.DATABASE_URL?.trim() ||
    (process.env.GITHUB_ACTIONS === 'true'
      ? 'postgresql://postgres:postgres@localhost:5433/shipde_dev?schema=public'
      : undefined);
  assert.ok(url && URL.canParse(url), 'Inject DATABASE_URL for a dedicated test database');
  // The spec activates versions, so it runs in its own schema built from the A3 migration:
  // other importers and previews on the same database never see or lose an activation.
  const run = randomUUID().slice(0, 8);
  const schema = `adr_ref_it_${run}`;
  const admin = new PrismaClient({ datasources: { db: { url } } });
  const migration = readFileSync(join(__dirname, MIGRATION), 'utf8')
    .split(/;\s*$/m)
    .map((statement) => statement.replace(/^\s*--.*$/gm, '').trim())
    .filter(Boolean);
  await admin.$executeRaw(Prisma.raw(`CREATE SCHEMA "${schema}"`));
  const isolated = new URL(url);
  isolated.searchParams.set('schema', schema);
  const prisma = new PrismaClient({ datasources: { db: { url: isolated.toString() } } });
  t.after(async () => {
    await prisma.$disconnect();
    await admin.$executeRaw(Prisma.raw(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`));
    await admin.$disconnect();
  });
  await admin.$transaction(async (tx) => {
    await tx.$executeRaw(Prisma.raw(`SET LOCAL search_path TO "${schema}"`));
    for (const statement of migration) await tx.$executeRaw(Prisma.raw(statement));
  });
  const provenance = (expectedSha256: string, tag: string) => ({
    source: 'thanglequoc/vietnamese-provinces-database@fixture',
    datasetVersion: `it-${run}-${tag}`,
    expectedSha256,
    importer: 'integration-spec',
  });
  const activeLabels = async () =>
    (
      await prisma.addressReferenceVersion.findMany({
        where: { status: 'ACTIVE' },
        select: { label: true },
      })
    ).map((row) => row.label);
  const ours = () =>
    prisma.addressReferenceVersion.count({
      where: { dataset_version: { startsWith: `it-${run}-` } },
    });

  // A valid release becomes the single active version with full provenance.
  const a = release();
  const first = await importReferenceDataset(prisma, a.bytes, provenance(a.sha256, 'a'));
  assert.equal(first.status, 'IMPORTED');
  const row = await prisma.addressReferenceVersion.findUniqueOrThrow({
    where: { id: first.versionId },
    include: { _count: { select: { units: true } } },
  });
  assert.deepEqual(
    [row.source, row.sha256, row.province_count, row.district_count, row.ward_count],
    ['thanglequoc/vietnamese-provinces-database@fixture', a.sha256, 4, 0, 9]
  );
  assert.equal(row.imported_by, 'integration-spec');
  assert.ok(row.imported_at instanceof Date && row.activated_at instanceof Date);
  assert.equal(row._count.units, 13);
  assert.deepEqual(await activeLabels(), [first.label]);

  // The preview matcher reads it.
  const store = new AddressReferenceStore(prisma as unknown as PrismaService);
  assert.equal((await store.active()).version, first.label);

  // Same file again: no new version, activation unchanged.
  const again = await importReferenceDataset(prisma, a.bytes, provenance(a.sha256, 'a2'));
  assert.deepEqual([again.status, again.versionId], ['UNCHANGED', first.versionId]);
  assert.equal(await ours(), 1);

  // Invalid releases are rejected whole; the active version stays.
  const duplicate = release((doc) => (doc.wards[5].code = doc.wards[4].code));
  const malformed = release((doc) => delete doc.wards[0].full_name);
  const other = release();
  for (const [bytes, sha256, code] of [
    [duplicate.bytes, duplicate.sha256, 'DUPLICATE_CODE'],
    [malformed.bytes, malformed.sha256, 'MALFORMED_ROW'],
    [other.bytes, a.sha256, 'CHECKSUM_MISMATCH'],
  ] as const) {
    await assert.rejects(
      importReferenceDataset(prisma, bytes, provenance(sha256, 'bad')),
      (error: unknown) => error instanceof ReferenceDatasetError && error.code === code
    );
  }
  assert.equal(await ours(), 1);
  assert.deepEqual(await activeLabels(), [first.label]);

  // A database failure after some rows were written rolls the whole import back.
  const failing = new Proxy(prisma, {
    get(target, key, receiver) {
      if (key !== '$transaction') return Reflect.get(target, key, receiver);
      return (fn: (tx: unknown) => Promise<unknown>, options: object) =>
        target.$transaction(
          (tx) =>
            fn(
              new Proxy(tx, {
                get(inner, name, innerReceiver) {
                  if (name !== 'addressReferenceUnit')
                    return Reflect.get(inner, name, innerReceiver);
                  return {
                    createMany: async (args: Prisma.AddressReferenceUnitCreateManyArgs) => {
                      const rows = Array.isArray(args.data) ? args.data : [args.data];
                      if (rows[0]?.level === 'WARD') throw new Error('injected failure');
                      return inner.addressReferenceUnit.createMany(args);
                    },
                  };
                },
              })
            ),
          options
        );
    },
  });
  const b = release();
  await assert.rejects(
    importReferenceDataset(failing, b.bytes, provenance(b.sha256, 'b')),
    /injected failure/
  );
  assert.equal(await prisma.addressReferenceVersion.count({ where: { sha256: b.sha256 } }), 0);
  assert.deepEqual(await activeLabels(), [first.label]);

  // A newer release supersedes; activation can roll back; exactly one is active throughout.
  const second = await importReferenceDataset(prisma, b.bytes, provenance(b.sha256, 'b'));
  assert.equal(second.status, 'IMPORTED');
  assert.deepEqual(await activeLabels(), [second.label]);
  assert.equal((await store.active()).version, second.label);
  assert.deepEqual(await activateReferenceVersion(prisma, first.label), {
    versionId: first.versionId,
    changed: true,
  });
  assert.deepEqual(await activeLabels(), [first.label]);
  await assert.rejects(activateReferenceVersion(prisma, `it-${run}-missing`), /NOT_FOUND/);
});
