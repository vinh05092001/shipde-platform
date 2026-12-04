import type { CarrierAddressResolution } from '@shipde/contracts';
import type { CarrierAddressReader } from './carrier-address-gate';
import type { ResolveQuery } from './resolve-query';

/** Synthetic identifier of a canonical code: visibly not real carrier data (FEAT-ADR-02 D1). */
const id = (code: string) => `X-${code}`;

/**
 * Test-only reader that maps every code (FEAT-ADR-02 D10): specs of other features stub the
 * carrier address mapping with it so they keep testing their own behaviour.
 */
export const everyCodeMapped: CarrierAddressReader = async (_tx, q: ResolveQuery) =>
  ({
    status: 'MAPPED',
    reason: null,
    unmapped_level: null,
    carrier_code: q.carrierCode,
    mapping_version: 'synthetic',
    effective_from: '2000-01-01T00:00:00.000Z',
    effective_to: null,
    source: 'synthetic',
    resolved_at: q.at.toISOString(),
    province: { canonical_code: q.province, carrier_identifier: id(q.province) },
    district:
      q.district === null
        ? null
        : { canonical_code: q.district, carrier_identifier: id(q.district) },
    ward: q.ward === null ? null : { canonical_code: q.ward, carrier_identifier: id(q.ward) },
  }) satisfies CarrierAddressResolution;
