import type { TrackingCanonicalStatus, TrackingStatusResolution } from '@shipde/contracts';
import type { StatusResolveQuery } from './resolve-query';

/**
 * Operational canonical taxonomy of FEAT-CAR-01 that a carrier observation may map to (D2). The
 * same list is the database CHECK on `tracking_status_mappings.canonical_status`.
 */
export const CANONICAL_TRACKING_STATUSES: readonly TrackingCanonicalStatus[] = [
  'READY_TO_PICK',
  'PICKING',
  'PICKED',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'DELIVERY_FAILED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
  'LOST',
  'DAMAGED',
];
const CANONICAL = new Set<string>(CANONICAL_TRACKING_STATUSES);

/** One carrier's mapping version: raw status (exact) -> canonical status. */
export interface StatusMappingVersion {
  version: string;
  effectiveFrom: Date;
  entries: ReadonlyMap<string, string>;
}

/**
 * The version in force at `at`: the latest `effectiveFrom` at or before it (D3). A version ends
 * where the next one starts, so the boundary instant belongs to the later version.
 */
export function effectiveVersion(
  versions: readonly StatusMappingVersion[],
  at: Date
): StatusMappingVersion | null {
  let best: StatusMappingVersion | null = null;
  for (const v of versions) {
    if (v.effectiveFrom.getTime() <= at.getTime()) {
      if (best === null || v.effectiveFrom.getTime() > best.effectiveFrom.getTime()) best = v;
    }
  }
  return best;
}

/**
 * Maps one raw carrier status at the query instant (D2, D4). Only an exact key of the version in
 * force counts: no case folding, trimming, prefix match, older version, other carrier or default.
 * Anything else is UNMAPPED with a null canonical status and the raw value returned unchanged.
 */
export function mapTrackingStatus(
  versions: readonly StatusMappingVersion[],
  query: StatusResolveQuery
): TrackingStatusResolution {
  const version = effectiveVersion(versions, query.at);
  const target = version?.entries.get(query.rawStatus);
  // A value outside the taxonomy is never passed on, even if storage were to hold one.
  const canonical =
    target !== undefined && CANONICAL.has(target) ? (target as TrackingCanonicalStatus) : null;
  return {
    carrier_code: query.carrierCode,
    raw_status: query.rawStatus,
    disposition: canonical === null ? 'UNMAPPED' : 'MAPPED',
    canonical_status: canonical,
    reason:
      version === null
        ? 'NO_EFFECTIVE_VERSION'
        : canonical === null
          ? 'RAW_STATUS_NOT_MAPPED'
          : null,
    mapping_version: version?.version ?? null,
    effective_from: version?.effectiveFrom.toISOString() ?? null,
    resolved_at: query.at.toISOString(),
  };
}
