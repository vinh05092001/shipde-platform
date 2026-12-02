import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { describeFailure, parseArgs } from './mapping-import-cli';
import {
  MappingSnapshotError,
  parseMappingSnapshot,
  SNAPSHOT_FORMAT,
  sha256Hex,
} from './mapping-snapshot';

const base = () => ({
  format: SNAPSHOT_FORMAT,
  carrier_code: 'GHN',
  version: 'GHN-TEST-2026-12',
  effective_from: '2026-12-10T00:00:00Z',
  effective_to: null as string | null,
  entries: [
    { level: 'PROVINCE', canonical_code: '79', carrier_identifier: 'P-79' },
    { level: 'WARD', canonical_code: '26740', carrier_identifier: 'W-26740' },
  ] as unknown[],
});

/** Serializes a snapshot and pairs it with its own checksum, as the operator would record it. */
function file(doc: unknown) {
  const bytes = Buffer.from(typeof doc === 'string' ? doc : JSON.stringify(doc));
  return {
    bytes,
    provenance: { source: 'ghn-master-data@test', expectedSha256: sha256Hex(bytes) },
  };
}

function rejection(doc: unknown): string {
  const { bytes, provenance } = file(doc);
  try {
    parseMappingSnapshot(bytes, provenance);
  } catch (error) {
    assert.ok(error instanceof MappingSnapshotError);
    return error.at ? `${error.code}@${error.at}` : error.code;
  }
  return 'ACCEPTED';
}

test('AC-ADR-02-08: a valid snapshot parses with provenance, aliases and a closed range', () => {
  const { bytes, provenance } = file({
    ...base(),
    carrier_code: 'VTP',
    effective_to: '2027-01-01T00:00:00.000+07:00',
  });
  const parsed = parseMappingSnapshot(bytes, provenance);
  assert.equal(parsed.carrierCode, 'VIETTEL_POST');
  assert.equal(parsed.version, 'GHN-TEST-2026-12');
  assert.equal(parsed.effectiveFrom.toISOString(), '2026-12-10T00:00:00.000Z');
  assert.equal(parsed.effectiveTo?.toISOString(), '2026-12-31T17:00:00.000Z');
  assert.equal(parsed.source, 'ghn-master-data@test');
  assert.equal(parsed.evidenceRef, `sha256:${provenance.expectedSha256}`);
  assert.deepEqual(parsed.entries, [
    { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'P-79' },
    { level: 'WARD', canonicalCode: '26740', carrierIdentifier: 'W-26740' },
  ]);
});

test('AC-ADR-02-08: checksum, provenance and JSON problems reject before any row is read', () => {
  const { bytes, provenance } = file(base());
  const code = (fn: () => unknown) => {
    try {
      fn();
    } catch (error) {
      return error instanceof MappingSnapshotError ? error.code : 'OTHER';
    }
    return 'ACCEPTED';
  };
  const other = sha256Hex(Buffer.from('other'));
  assert.equal(
    code(() => parseMappingSnapshot(bytes, { ...provenance, expectedSha256: other })),
    'CHECKSUM_MISMATCH'
  );
  assert.equal(
    code(() => parseMappingSnapshot(bytes, { ...provenance, expectedSha256: 'ABC' })),
    'INVALID_PROVENANCE'
  );
  assert.equal(
    code(() => parseMappingSnapshot(bytes, { ...provenance, source: 'two words' })),
    'INVALID_PROVENANCE'
  );
  assert.equal(rejection('{"format":'), 'INVALID_JSON');
  assert.equal(rejection(`﻿${JSON.stringify(base())}`), 'INVALID_JSON');
});

test('AC-ADR-02-08: malformed snapshots, rows and duplicates are rejected whole by position', () => {
  const with_ = (edit: (doc: ReturnType<typeof base>) => void) => {
    const doc = base();
    edit(doc);
    return rejection(doc);
  };
  assert.equal(
    with_((d) => (d.format = 'v0')),
    'MALFORMED_SNAPSHOT'
  );
  assert.equal(rejection({ ...base(), extra: 1 }), 'MALFORMED_SNAPSHOT');
  // Unknown carriers, prototype keys and lowercase spellings are not members, even via aliases.
  for (const carrier of ['NINJA', '__proto__', 'constructor', 'ghn', 7]) {
    assert.equal(rejection({ ...base(), carrier_code: carrier }), 'UNKNOWN_CARRIER@carrier_code');
  }
  assert.equal(
    with_((d) => (d.version = 'has space')),
    'MALFORMED_SNAPSHOT@version'
  );
  assert.equal(
    with_((d) => (d.entries = [])),
    'MALFORMED_SNAPSHOT@entries'
  );
  // Ranges: zone-less, impossible date, sub-millisecond, empty and reversed ranges.
  assert.equal(
    with_((d) => (d.effective_from = '2026-12-10T00:00:00')),
    'INVALID_RANGE@effective_from'
  );
  assert.equal(
    with_((d) => (d.effective_from = '2026-02-30T00:00:00Z')),
    'INVALID_RANGE@effective_from'
  );
  assert.equal(
    with_((d) => (d.effective_from = '2026-12-10T00:00:00.0001Z')),
    'INVALID_RANGE@effective_from'
  );
  assert.equal(
    with_((d) => (d.effective_to = '2026-12-10T00:00:00Z')),
    'INVALID_RANGE@effective_to'
  );
  assert.equal(
    with_((d) => (d.effective_to = '2026-12-01T00:00:00Z')),
    'INVALID_RANGE@effective_to'
  );
  const row = (over: Record<string, unknown>) =>
    with_(
      (d) =>
        (d.entries[1] = {
          level: 'WARD',
          canonical_code: '26740',
          carrier_identifier: 'W',
          ...over,
        })
    );
  // Numeric identifiers must be quoted strings so none is ever rounded on its way to the carrier.
  for (const bad of [
    { carrier_identifier: 1490 },
    { carrier_identifier: '   ' },
    { carrier_identifier: 'a\u0000b' },
    { carrier_identifier: 'x'.repeat(65) },
    { carrier_identifier: '\ud800' },
    { canonical_code: '7a' },
    { canonical_code: 79 },
    { level: 'COUNTRY' },
    { note: 'extra column' },
  ]) {
    assert.equal(row(bad), 'MALFORMED_ROW@entries[1]', JSON.stringify(Object.keys(bad)));
  }
  assert.equal(row({ carrier_identifier: '🙂'.repeat(64) }), 'ACCEPTED');
  assert.equal(
    with_((d) =>
      d.entries.push({ level: 'WARD', canonical_code: '26740', carrier_identifier: 'W-2' })
    ),
    'DUPLICATE_CODE@entries[2]'
  );
  // The same code at another level is a different key.
  assert.equal(
    with_((d) =>
      d.entries.push({ level: 'DISTRICT', canonical_code: '79', carrier_identifier: 'D-79' })
    ),
    'ACCEPTED'
  );
});

test('AC-ADR-02-08: the CLI takes exactly one import command and reports codes only', () => {
  const args = ['import', '--file', 'snap.json', '--sha256', 'a'.repeat(64), '--source', 'ghn@x'];
  assert.deepEqual(parseArgs(args), { file: 'snap.json', sha256: 'a'.repeat(64), source: 'ghn@x' });
  for (const bad of [
    args.slice(0, 5),
    ['activate', ...args.slice(1)],
    [...args, '--source', 'y'],
    [...args, '--x', 'y'],
  ]) {
    assert.throws(() => parseArgs(bad), /usage/);
  }
  assert.deepEqual(describeFailure(new MappingSnapshotError('MALFORMED_ROW', 'entries[3]')), {
    code: 'MALFORMED_ROW',
    at: 'entries[3]',
  });
  // A driver error's message (which may hold a connection string) is never printed.
  class DriverError extends Error {}
  assert.deepEqual(describeFailure(new DriverError('postgres://user:secret@host/db')), {
    code: 'FAILED',
    error: 'DriverError',
  });
});

test('AC-ADR-02-08: a repeated JSON key is rejected, however it is spelled', () => {
  const doc = JSON.stringify(base());
  const row = '{"level":"WARD","canonical_code":"26740","carrier_identifier":"W-26740"}';
  // JSON.parse keeps the last occurrence, so the forbidden numeric identifier would be lost.
  const twice = row.replace(
    '"carrier_identifier"',
    '"carrier\\u005fidentifier":1490,"carrier_identifier"'
  );
  assert.equal(rejection(doc.replace(row, twice)), 'DUPLICATE_KEY');
  const escaped = row.replace(
    '"carrier_identifier"',
    '"carrier\u005fidentifier":1490,"carrier_identifier"'
  );
  assert.equal(rejection(doc.replace(row, escaped)), 'DUPLICATE_KEY');
  assert.equal(rejection(doc.replace('"version":', '"version":"X","version":')), 'DUPLICATE_KEY');
  // Key-like text inside a string value and the same key in sibling objects are not repeats.
  const quoted = { ...base(), version: 'GHN-Q' };
  quoted.entries[1] = {
    level: 'WARD',
    canonical_code: '26740',
    carrier_identifier: 'a","level":"b',
  };
  assert.equal(rejection(quoted), 'ACCEPTED');
});

test('AC-ADR-02-08: the checksum is accepted in either case and stored in lowercase', () => {
  const { bytes, provenance } = file(base());
  const upper = { ...provenance, expectedSha256: provenance.expectedSha256.toUpperCase() };
  assert.equal(
    parseMappingSnapshot(bytes, upper).evidenceRef,
    `sha256:${provenance.expectedSha256}`
  );
});
