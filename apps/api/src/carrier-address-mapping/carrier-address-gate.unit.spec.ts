import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { type CarrierAddressReader, gateAddress } from './carrier-address-gate';
import { buildResolution, type MappingEntryRow, type MappingVersionRow } from './resolution';
import type { ResolveQuery } from './resolve-query';

const at = new Date('2026-12-04T03:00:00.000Z');
const version: MappingVersionRow = {
  version: 'GHN-SYNTH-1',
  effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
  effectiveTo: null,
  source: 'synthetic unit fixture',
};
const entries: MappingEntryRow[] = [
  { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'P-79' },
  { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: 'D-760' },
  { level: 'WARD', canonicalCode: '26734', carrierIdentifier: 'W-26734' },
];
const confirmed = { province_code: '79', district_code: '760', ward_code: '26734' };

/** The A1 resolution rules over one in-memory version; records every query it is asked. */
function reader(v: MappingVersionRow | null) {
  const asked: ResolveQuery[] = [];
  const read: CarrierAddressReader = async (_tx, q) => {
    asked.push(q);
    return buildResolution(q, v, v ? entries : []);
  };
  return { read, asked };
}

test('AC-ADR-02-09: the gate passes only a MAPPED address and stops with the unmapped level', async () => {
  const tx = {} as never;
  const mapped = reader(version);
  assert.deepEqual(await gateAddress(mapped.read, tx, 'GHN', confirmed, at), {
    mapped: true,
    ids: { mapping_version: 'GHN-SYNTH-1', province: 'P-79', district: 'D-760', ward: 'W-26734' },
  });
  assert.deepEqual(mapped.asked, [
    { carrierCode: 'GHN', province: '79', district: '760', ward: '26734', at },
  ]);
  // A two-tier address (no district) maps without borrowing a district identifier.
  const twoTier = await gateAddress(
    mapped.read,
    tx,
    'GHN',
    { ...confirmed, district_code: null },
    at
  );
  assert.deepEqual(twoTier, {
    mapped: true,
    ids: { mapping_version: 'GHN-SYNTH-1', province: 'P-79', district: null, ward: 'W-26734' },
  });
  // A ward the version does not hold: NOT_MAPPED at WARD, nothing borrowed.
  const ward = await gateAddress(mapped.read, tx, 'GHN', { ...confirmed, ward_code: '26737' }, at);
  assert.deepEqual(ward, { mapped: false, reason: 'CODE_NOT_MAPPED', level: 'WARD' });
  const district = await gateAddress(
    mapped.read,
    tx,
    'GHN',
    { ...confirmed, district_code: '761' },
    at
  );
  assert.deepEqual(district, { mapped: false, reason: 'CODE_NOT_MAPPED', level: 'DISTRICT' });
  // No effective version: no level, no identifiers.
  const none = reader(null);
  assert.deepEqual(await gateAddress(none.read, tx, 'GHTK', confirmed, at), {
    mapped: false,
    reason: 'NO_EFFECTIVE_VERSION',
    level: null,
  });
  // An address without confirmed codes is never looked up.
  const unconfirmed = reader(version);
  const blank = { province_code: null, district_code: null, ward_code: null };
  assert.deepEqual(await gateAddress(unconfirmed.read, tx, 'GHN', blank, at), {
    mapped: false,
    reason: 'NOT_CONFIRMED',
    level: null,
  });
  assert.equal(unconfirmed.asked.length, 0);
});
