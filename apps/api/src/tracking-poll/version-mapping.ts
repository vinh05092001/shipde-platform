import type { CarrierCodeEnum, Prisma, ShipmentStatusEnum } from '@prisma/client';
import type { TrackingCanonicalStatus } from '@shipde/contracts';
import {
  mapTrackingStatus,
  type StatusMappingVersion,
} from '../tracking-status-mapping/status-mapper';
import type { CheckedEvent } from './poll-policy';

/** FEAT-TRK-03 bound of `tracking_status_mappings.raw_status`: a longer status is never a key. */
const MAX_MAPPING_KEY = 100;

/**
 * D19: how a canonical status is stored in the coarser `shipment_events.normalized_status`.
 * Complete at compile time: a new canonical status fails the build until it is placed here.
 */
export const STORED_STATUS: Readonly<Record<TrackingCanonicalStatus, ShipmentStatusEnum>> = {
  READY_TO_PICK: 'PICKING',
  PICKING: 'PICKING',
  // The carrier holds the parcel: late-delivery reads the first IN_TRANSIT as the pickup time.
  PICKED: 'IN_TRANSIT',
  IN_TRANSIT: 'IN_TRANSIT',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY',
  DELIVERED: 'DELIVERED',
  // A failed attempt returns to transit (redelivery or return); never counted as an attempt.
  DELIVERY_FAILED: 'IN_TRANSIT',
  RETURNING: 'RETURNING',
  RETURNED: 'RETURNED',
  CANCELLED: 'CANCELLED',
  LOST: 'LOST',
  DAMAGED: 'DAMAGED',
};

export type UnmappedReason = 'NO_EFFECTIVE_VERSION' | 'RAW_STATUS_NOT_MAPPED';
export type StoredScan = CheckedEvent & { normalized_status: ShipmentStatusEnum };
export type MappedScans = {
  events: StoredScan[];
  failedAttempts: CheckedEvent[];
  /** Scans no version maps; they are not stored (D4, D20). */
  unmappedScans: number;
  /** Distinct unmapped raw statuses with the reason of their newest-occurring scan (D20). */
  unmapped: Map<string, UnmappedReason>;
};

const codePoints = (value: string) => [...value].length;

/**
 * D18: the carrier's versions that can be in force at any scan (start at or before the newest
 * scan) and only their entries for the answer's distinct raw statuses, never the whole table.
 */
export async function loadVersions(
  tx: Prisma.TransactionClient,
  carrier: CarrierCodeEnum,
  scans: readonly CheckedEvent[]
): Promise<StatusMappingVersion[]> {
  if (scans.length === 0) return [];
  const newest = new Date(Math.max(...scans.map((scan) => scan.occurred_at.getTime())));
  const versions = await tx.trackingStatusMappingVersion.findMany({
    where: { carrierCode: carrier, effectiveFrom: { lte: newest } },
    orderBy: { effectiveFrom: 'asc' },
    select: { id: true, version: true, effectiveFrom: true },
  });
  if (versions.length === 0) return [];
  const keys = [...new Set(scans.map((scan) => scan.raw_status))].filter(
    (raw) => codePoints(raw) <= MAX_MAPPING_KEY
  );
  const rows =
    keys.length === 0
      ? []
      : await tx.trackingStatusMapping.findMany({
          where: { versionId: { in: versions.map((v) => v.id) }, rawStatus: { in: keys } },
          select: { versionId: true, rawStatus: true, canonicalStatus: true },
        });
  return versions.map((v) => ({
    version: v.version,
    effectiveFrom: v.effectiveFrom,
    entries: new Map(
      rows
        .filter((row) => row.versionId === v.id)
        .map((row) => [row.rawStatus, row.canonicalStatus])
    ),
  }));
}

/** D18-D20: each scan through the version in force at its own `occurred_at` (FEAT-TRK-03 D3, D4). */
export function mapScans(
  carrier: CarrierCodeEnum,
  versions: readonly StatusMappingVersion[],
  scans: readonly CheckedEvent[]
): MappedScans {
  const out: MappedScans = {
    events: [],
    failedAttempts: [],
    unmappedScans: 0,
    unmapped: new Map(),
  };
  const newestUnmapped = new Map<string, number>();
  for (const scan of scans) {
    const result = mapTrackingStatus(versions, {
      carrierCode: carrier,
      rawStatus: scan.raw_status,
      at: scan.occurred_at,
    });
    if (result.canonical_status === 'DELIVERY_FAILED') out.failedAttempts.push(scan);
    if (result.canonical_status !== null) {
      out.events.push({ ...scan, normalized_status: STORED_STATUS[result.canonical_status] });
      continue;
    }
    out.unmappedScans += 1;
    const when = scan.occurred_at.getTime();
    if ((newestUnmapped.get(scan.raw_status) ?? -Infinity) <= when) {
      newestUnmapped.set(scan.raw_status, when);
      out.unmapped.set(scan.raw_status, result.reason as UnmappedReason);
    }
  }
  return out;
}

/** Reads the versions and maps one answer's scans, inside the caller's transaction (D18). */
export async function mapPolledScans(
  tx: Prisma.TransactionClient,
  carrier: CarrierCodeEnum,
  scans: readonly CheckedEvent[]
): Promise<MappedScans> {
  return mapScans(carrier, await loadVersions(tx, carrier, scans), scans);
}

/** Resolve using the same exact carrier, raw key and event-time version as intake. */
export async function isFailedDelivery(
  tx: Prisma.TransactionClient,
  carrier: CarrierCodeEnum,
  event: StoredScan | null | undefined
): Promise<boolean> {
  if (event?.normalized_status !== STORED_STATUS.DELIVERY_FAILED) return false;
  return (
    mapTrackingStatus(await loadVersions(tx, carrier, [event]), {
      carrierCode: carrier,
      rawStatus: event.raw_status,
      at: event.occurred_at,
    }).canonical_status === 'DELIVERY_FAILED'
  );
}
