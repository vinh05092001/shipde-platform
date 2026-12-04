import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { SEED_COMPATIBILITY_MAPPINGS } from '@shipde/testkit';
import { mapTrackingStatus, type StatusMappingVersion } from './status-mapper';

const MIGRATION = join(
  __dirname,
  '../../../../prisma/migrations/20261205130000_feat_trk_03_a2_golden_status_crosswalk/migration.sql'
);
const sql = readFileSync(MIGRATION, 'utf8');

/** The `(version_id, raw_status, canonical_status)` tuples the migration inserts, by version id. */
function entries(): Map<string, [string, string][]> {
  const out = new Map<string, [string, string][]>();
  for (const m of sql.matchAll(/\('([0-9a-f-]{36})', '([^']+)', '([A-Z_]+)'\)/g)) {
    const list = out.get(m[1]) ?? [];
    list.push([m[2], m[3]]);
    out.set(m[1], list);
  }
  return out;
}

/** The version rows: id -> carrier, label and start. */
function versions(): Map<string, { carrier: string; label: string; from: string }> {
  const out = new Map<string, { carrier: string; label: string; from: string }>();
  const re =
    /\('([0-9a-f-]{36})', '(GHN|GHTK|VIETTEL_POST|JT)', '([^']+)', '([^']+)', '[^']+', '[^']+'\)/g;
  for (const m of sql.matchAll(re)) out.set(m[1], { carrier: m[2], label: m[3], from: m[4] });
  return out;
}

test('AC-TRK-03-09: the first GHN and GHTK versions are exactly the CAR-01 MAPPED STATUS rows', () => {
  const byCarrier = new Map<string, [string, string][]>();
  const vs = versions();
  assert.deepEqual([...vs.values()].map((v) => v.carrier).sort(), ['GHN', 'GHTK']);
  for (const [id, list] of entries()) {
    const v = vs.get(id);
    assert.ok(v, `entry for an unknown version ${id}`);
    assert.equal(v.label, 'CAR-01-2026-10-31');
    assert.equal(v.from, '0001-01-01T00:00:00Z');
    byCarrier.set(v.carrier, list);
  }
  for (const carrier of ['GHN', 'GHTK']) {
    const expected = SEED_COMPATIBILITY_MAPPINGS.filter(
      (m) => m.domain === 'STATUS' && m.carrier_code === carrier && m.disposition === 'MAPPED'
    ).map((m) => [m.raw_key, m.canonical_code]);
    assert.deepEqual(byCarrier.get(carrier), expected, carrier);
  }
  assert.deepEqual([byCarrier.get('GHN')?.length, byCarrier.get('GHTK')?.length], [17, 15]);
  // Each version gets its platform audit row in the same migration (D12).
  assert.match(sql, /INSERT INTO "audit_logs"[\s\S]+'TRACKING_STATUS_MAPPING_VERSION_PUBLISHED'/);
});

test('AC-TRK-03-09: the seeded versions answer the CAR-01 golden lookups', () => {
  const vs = versions();
  const seeded = new Map<string, StatusMappingVersion>();
  for (const [id, list] of entries()) {
    const v = vs.get(id) as { carrier: string; label: string; from: string };
    seeded.set(v.carrier, {
      version: v.label,
      effectiveFrom: new Date(v.from),
      entries: new Map(list),
    });
  }
  const at = new Date('2026-12-04T00:00:00Z');
  const look = (carrier: 'GHN' | 'GHTK', rawStatus: string) =>
    mapTrackingStatus([seeded.get(carrier) as StatusMappingVersion], {
      carrierCode: carrier,
      rawStatus,
      at,
    }).canonical_status;
  assert.equal(look('GHN', 'delivery_fail'), 'DELIVERY_FAILED');
  assert.equal(look('GHN', 'some_weird_unknown_status_xyz'), null);
  assert.equal(look('GHTK', '9999'), null);
  assert.equal(look('GHTK', '9'), 'DELIVERY_FAILED');
  assert.equal(look('GHTK', '13'), null);
  assert.equal(look('GHTK', '20'), 'RETURNING');
  assert.equal(look('GHTK', '-1'), 'CANCELLED');
});
