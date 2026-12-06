import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeCarrierAddressResolution,
  validateAddressResolveInput,
} from '@/features/carrier-address-mappings/carrier-address-mappings-api';

describe('carrier-address-mappings-api', () => {
  it('validates canonical carrier codes, GSO digit codes (leading zeros kept), and RFC3339 ms instants', () => {
    assert.equal(
      validateAddressResolveInput({
        carrierCode: 'GHN',
        provinceCode: '01',
        wardCode: '00001',
        at: '2026-12-06T02:00:00.123Z',
      }),
      null
    );
    assert.notEqual(
      validateAddressResolveInput({
        carrierCode: 'VTP',
        provinceCode: '01',
      }),
      null
    );
    assert.notEqual(
      validateAddressResolveInput({
        carrierCode: 'GHN',
        provinceCode: 'HN-01',
      }),
      null
    );
    assert.notEqual(
      validateAddressResolveInput({
        carrierCode: 'GHN',
        provinceCode: '01',
        at: '2026-12-06T02:00:00',
      }),
      null
    );
  });

  it('decodes two-tier MAPPED and CODE_NOT_MAPPED responses strictly and rejects inconsistent states', () => {
    const mapped = decodeCarrierAddressResolution({
      status: 'MAPPED',
      reason: null,
      unmapped_level: null,
      carrier_code: 'GHN',
      mapping_version: 'GHN-2026-12-01',
      effective_from: '2026-12-01T00:00:00.000Z',
      effective_to: null,
      source: 'GHN master-data snapshot',
      resolved_at: '2026-12-06T02:00:00.000Z',
      province: { canonical_code: '79', carrier_identifier: '202' },
      district: null,
      ward: { canonical_code: '26734', carrier_identifier: '20101' },
    });
    assert.equal(mapped.district, null);
    assert.equal(mapped.ward?.carrier_identifier, '20101');

    const unmapped = decodeCarrierAddressResolution({
      status: 'NOT_MAPPED',
      reason: 'CODE_NOT_MAPPED',
      unmapped_level: 'WARD',
      carrier_code: 'GHN',
      mapping_version: 'GHN-2026-12-01',
      effective_from: '2026-12-01T00:00:00.000Z',
      effective_to: null,
      source: 'GHN master-data snapshot',
      resolved_at: '2026-12-06T02:00:00.000Z',
      province: { canonical_code: '79', carrier_identifier: '202' },
      district: { canonical_code: '760', carrier_identifier: '1442' },
      ward: { canonical_code: '99999', carrier_identifier: null },
    });
    assert.equal(unmapped.unmapped_level, 'WARD');

    assert.throws(() =>
      decodeCarrierAddressResolution({
        ...mapped,
        ward: { canonical_code: '26734', carrier_identifier: null },
      })
    );
  });
});
