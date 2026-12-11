import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import type { PrismaService } from '../prisma/prisma.service';
import { normalizeAddress } from './normalize';
import { parseArgs, runReferenceCli } from './reference-cli';
import {
  parseReferenceDataset,
  ReferenceDatasetError,
  sha256Hex,
  type Provenance,
} from './reference-dataset';
import { AddressReferenceStore, SEED_REFERENCE } from './reference-store';

// The committed fixture is synthetic test data in the dataset's two-tier layout, pinned like a release.
const FIXTURE = Buffer.from(
  readFileSync(join(__dirname, 'fixtures', 'vn-units-two-tier.fixture.json'), 'utf8').replace(
    /\r\n/g,
    '\n'
  )
);
const FIXTURE_SHA256 = '6bb0d5995a4fcaf9da9c27216a12beb38a744e2ba1facf7a623f71cdaaf4d8ee';
const provenance = (expectedSha256: string): Provenance => ({
  source: 'thanglequoc/vietnamese-provinces-database@fixture',
  datasetVersion: 'fixture-1',
  expectedSha256,
  importer: 'unit-spec',
});

/** Re-pins a mutated copy of the fixture so only the content check can fail. */
function mutated(edit: (doc: { provinces: object[]; wards: object[] }) => void) {
  const doc = JSON.parse(FIXTURE.toString('utf8'));
  edit(doc);
  const bytes = Buffer.from(JSON.stringify(doc));
  return () => parseReferenceDataset(bytes, provenance(sha256Hex(bytes)));
}

const rejects = (run: () => unknown, code: string, at?: string) =>
  assert.throws(run, (error: unknown) => {
    assert.ok(error instanceof ReferenceDatasetError);
    assert.equal(error.code, code);
    if (at) assert.equal(error.at, at);
    return true;
  });

test('AC-ADR-01-11: a pinned two-tier release parses into a labelled version the matcher reads', () => {
  const parsed = parseReferenceDataset(FIXTURE, provenance(FIXTURE_SHA256));
  assert.equal(parsed.sha256, FIXTURE_SHA256);
  assert.equal(parsed.label, 'fixture-1+6bb0d5995a4f');
  assert.deepEqual(parsed.counts, { PROVINCE: 4, DISTRICT: 0, WARD: 9 });
  const hcm = parsed.units.find((u) => u.code === '79');
  assert.deepEqual([hcm?.type, hcm?.name, hcm?.parent], ['Thành phố', 'Hồ Chí Minh', null]);
  assert.ok(hcm?.aliases?.includes('hcm'), 'seed aliases carry over when code and name agree');

  const match = (input: Parameters<typeof normalizeAddress>[0]) =>
    normalizeAddress(input, parsed.units, parsed.label);
  const exact = match({ province: 'Tp HCM', ward: 'P. Bến Thành' });
  assert.equal(exact.status, 'MATCHED');
  assert.equal(exact.reference_version, 'fixture-1+6bb0d5995a4f');
  assert.deepEqual(exact.candidates, [
    {
      province: { code: '79', name: 'Thành phố Hồ Chí Minh' },
      district: null,
      ward: { code: '26743', name: 'Phường Bến Thành' },
    },
  ]);
  const ambiguous = match({ province: 'HCM', ward: 'Cu Chi' });
  assert.equal(ambiguous.status, 'AMBIGUOUS');
  assert.deepEqual(
    ambiguous.candidates.map((c) => c.ward?.code),
    ['27496', '27499']
  );
  assert.equal(match({ province: 'HCM', ward: 'Xã Củ Chi' }).candidates[0]?.ward?.code, '27496');
  assert.equal(match({ province: 'HCM', ward: 'Côn Đảo' }).status, 'MATCHED');
  // The two-tier release has no districts: the required district text is kept but not matched
  // (D12.4, decision 2026-12-11), so the preview agrees with what a save stores.
  assert.equal(match({ province: 'HCM', district: 'Quận 1' }).unmatched_level, null);
  assert.equal(
    match({ province: 'HCM', district: 'Quận 1', ward: 'Xã Củ Chi' }).candidates[0]?.ward?.code,
    '27496'
  );
});

test('AC-ADR-01-11: a checksum mismatch or an unpinned provenance rejects the whole file', () => {
  const tampered = Buffer.from(FIXTURE);
  tampered[tampered.length - 2] ^= 1;
  rejects(() => parseReferenceDataset(tampered, provenance(FIXTURE_SHA256)), 'CHECKSUM_MISMATCH');
  rejects(
    () => parseReferenceDataset(FIXTURE, provenance(FIXTURE_SHA256.toUpperCase())),
    'INVALID_PROVENANCE'
  );
  rejects(
    () => parseReferenceDataset(FIXTURE, { ...provenance(FIXTURE_SHA256), importer: '' }),
    'INVALID_PROVENANCE'
  );
});

test('AC-ADR-01-11: a malformed row, a duplicate code or an unknown parent rejects the whole file', () => {
  rejects(
    mutated((doc) => delete (doc.wards[2] as { full_name?: string }).full_name),
    'MALFORMED_ROW',
    'wards[2]'
  );
  rejects(
    mutated((doc) => Object.assign(doc.wards[0], { full_name: 'Quận Ba Đình' })),
    'MALFORMED_ROW',
    'wards[0]'
  );
  rejects(
    mutated((doc) => Object.assign(doc.provinces[1], { code: '048' })),
    'MALFORMED_ROW',
    'provinces[1]'
  );
  rejects(
    mutated((doc) => Object.assign(doc.wards[5], { code: '26734' })),
    'DUPLICATE_CODE',
    'wards[5]'
  );
  rejects(
    mutated((doc) => Object.assign(doc.wards[3], { province_code: '99' })),
    'UNKNOWN_PARENT',
    'wards[3]'
  );
  rejects(
    mutated((doc) => (doc.provinces = [])),
    'MALFORMED_ROW',
    'document'
  );
  const notJson = Buffer.from('{"provinces": [');
  rejects(() => parseReferenceDataset(notJson, provenance(sha256Hex(notJson))), 'INVALID_JSON');
});

test('AC-ADR-01-11: the matcher reads the active version and falls back to the seed before any import', async () => {
  let active: { id: string; label: string } | null = null;
  let unitReads = 0;
  const prisma = {
    addressReferenceVersion: { findFirst: async () => active },
    addressReferenceUnit: {
      findMany: async () => {
        unitReads += 1;
        return [
          {
            code: '79',
            level: 'PROVINCE',
            unit_type: 'Thành phố',
            name: 'Hồ Chí Minh',
            parent_code: null,
            aliases: ['hcm'],
          },
          {
            code: '26743',
            level: 'WARD',
            unit_type: 'Phường',
            name: 'Bến Thành',
            parent_code: '79',
            aliases: [],
          },
        ];
      },
    },
  } as unknown as PrismaService;
  const store = new AddressReferenceStore(prisma);

  assert.equal(await store.active(), SEED_REFERENCE);
  active = { id: 'v1', label: 'v2.1.0+abc' };
  const first = await store.active();
  assert.equal(first.version, 'v2.1.0+abc');
  assert.equal(
    normalizeAddress({ province: 'hcm', ward: 'ben thanh' }, first.units, first.version)
      .candidates[0]?.ward?.code,
    '26743'
  );
  assert.equal(await store.active(), first, 'an immutable version is loaded once');
  assert.equal(unitReads, 1);
});

test('AC-ADR-01-11: the CLI accepts only the documented arguments', async () => {
  assert.deepEqual([...parseArgs(['--label', 'x'])], [['label', 'x']]);
  assert.throws(() => parseArgs(['--label', 'x', '--label', 'y']), /usage/);
  assert.throws(() => parseArgs(['label', 'x']), /usage/);
  const noDb = {} as Parameters<typeof runReferenceCli>[1];
  await assert.rejects(runReferenceCli(['import', '--file', 'x.json'], noDb), /usage/);
  await assert.rejects(runReferenceCli(['drop', '--label', 'x'], noDb), /usage/);
});
