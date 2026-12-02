import type { CarrierAddressLevelMapping, CarrierAddressResolution } from '@shipde/contracts';
import type { AddressLevel, ResolveQuery } from './resolve-query';

export interface MappingVersionRow {
  version: string;
  effectiveFrom: Date;
  effectiveTo: Date | null;
  source: string;
}

export interface MappingEntryRow {
  level: AddressLevel;
  canonicalCode: string;
  carrierIdentifier: string;
}

/**
 * Builds the resolution from the version effective at `query.at` and its entries for the
 * requested codes (D3, D4). Only exact (level, canonical code) entries of that one version count:
 * a missing level is NOT_MAPPED and is never filled from a parent, another version or carrier.
 */
export function buildResolution(
  query: ResolveQuery,
  version: MappingVersionRow | null,
  entries: readonly MappingEntryRow[]
): CarrierAddressResolution {
  const lookup = (level: AddressLevel, code: string): CarrierAddressLevelMapping => {
    const id = entries.find(
      (e) => e.level === level && e.canonicalCode === code
    )?.carrierIdentifier;
    // A blank identifier is no identifier: it is unmapped, never sent to a carrier (D3, D6).
    return { canonical_code: code, carrier_identifier: id?.trim() ? id : null };
  };
  const province = lookup('PROVINCE', query.province);
  const district = query.district === null ? null : lookup('DISTRICT', query.district);
  const ward = query.ward === null ? null : lookup('WARD', query.ward);
  const levels: [AddressLevel, CarrierAddressLevelMapping | null][] = [
    ['PROVINCE', province],
    ['DISTRICT', district],
    ['WARD', ward],
  ];
  const unmapped = levels.find(([, m]) => m !== null && m.carrier_identifier === null)?.[0] ?? null;
  const reason = version === null ? 'NO_EFFECTIVE_VERSION' : unmapped ? 'CODE_NOT_MAPPED' : null;
  return {
    status: reason === null ? 'MAPPED' : 'NOT_MAPPED',
    reason,
    unmapped_level: unmapped,
    carrier_code: query.carrierCode,
    mapping_version: version?.version ?? null,
    effective_from: version?.effectiveFrom.toISOString() ?? null,
    effective_to: version?.effectiveTo?.toISOString() ?? null,
    source: version?.source ?? null,
    resolved_at: query.at.toISOString(),
    province,
    district,
    ward,
  };
}
