import { Inject, Injectable } from '@nestjs/common';
import type { CarrierCodeEnum, Prisma } from '@prisma/client';
import type { TrackingUnmappedStatus } from '@shipde/contracts';
import { authorizePlatformAdmin, type PlatformActor } from '../admin-jobs/admin-jobs.service';
import { PrismaService } from '../prisma/prisma.service';
import { RAW_STATUS_MAX_CODE_POINTS } from './resolve-query';
import { mapTrackingStatus, type StatusMappingVersion } from './status-mapper';
import {
  invalidQueueQuery,
  parseUnmappedQueueQuery,
  type UnmappedQueueQuery,
} from './unmapped-query';

export type QueueRow = {
  carrier_code: CarrierCodeEnum;
  raw_status: string;
  first_seen_at: Date;
  last_seen_at: Date;
  seen_count: number;
  last_reason: string;
};

export type UnmappedQueuePage = {
  query: UnmappedQueueQuery;
  total: number;
  items: TrackingUnmappedStatus[];
};

/**
 * D16: one queue row with its reading at `now` through the carrier's version in force then. Only an
 * exact key of that version maps (D4), so a status a later publication maps reads MAPPED and any
 * other stays UNMAPPED with its reason. The stored row itself is shown unchanged.
 */
export function queueItem(
  row: QueueRow,
  versions: readonly StatusMappingVersion[],
  now: Date
): TrackingUnmappedStatus {
  return {
    carrier_code: row.carrier_code,
    raw_status: row.raw_status,
    first_seen_at: row.first_seen_at.toISOString(),
    last_seen_at: row.last_seen_at.toISOString(),
    seen_count: row.seen_count,
    last_reason:
      row.last_reason === 'NO_EFFECTIVE_VERSION' ? 'NO_EFFECTIVE_VERSION' : 'RAW_STATUS_NOT_MAPPED',
    current: mapTrackingStatus(versions, {
      carrierCode: row.carrier_code,
      rawStatus: row.raw_status,
      at: now,
    }),
  };
}

/**
 * D16: per carrier on the page, the version in force at `now` and only its entries for the page's
 * raw statuses. A raw status longer than any key (D5 bound) is never looked up.
 */
export async function loadVersionsInForce(
  tx: Prisma.TransactionClient,
  rows: readonly QueueRow[],
  now: Date
): Promise<Map<CarrierCodeEnum, StatusMappingVersion[]>> {
  const out = new Map<CarrierCodeEnum, StatusMappingVersion[]>();
  for (const carrier of new Set(rows.map((r) => r.carrier_code))) {
    // (carrier_code, effective_from) is unique, so the latest start at or before now is one row.
    const version = await tx.trackingStatusMappingVersion.findFirst({
      where: { carrierCode: carrier, effectiveFrom: { lte: now } },
      orderBy: { effectiveFrom: 'desc' },
      select: { id: true, version: true, effectiveFrom: true },
    });
    if (!version) {
      out.set(carrier, []);
      continue;
    }
    const keys = rows
      .filter((r) => r.carrier_code === carrier)
      .map((r) => r.raw_status)
      .filter((raw) => [...raw].length <= RAW_STATUS_MAX_CODE_POINTS);
    const entries =
      keys.length === 0
        ? []
        : await tx.trackingStatusMapping.findMany({
            where: { versionId: version.id, rawStatus: { in: keys } },
            select: { rawStatus: true, canonicalStatus: true },
          });
    out.set(carrier, [
      {
        version: version.version,
        effectiveFrom: version.effectiveFrom,
        entries: new Map(entries.map((e) => [e.rawStatus, e.canonicalStatus])),
      },
    ]);
  }
  return out;
}

/** FEAT-TRK-03 A3: platform operators read the unmapped-status queue (D14–D16). Writes nothing. */
@Injectable()
export class UnmappedQueueService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** One snapshot, so the role check, the total, the page and the readings agree (D14). */
  async list(actor: PlatformActor, raw: Record<string, unknown>): Promise<UnmappedQueuePage> {
    return this.db.$transaction((tx) => this.read(tx, actor, raw, new Date()), {
      isolationLevel: 'RepeatableRead',
    });
  }

  private async read(
    tx: Prisma.TransactionClient,
    actor: PlatformActor,
    raw: Record<string, unknown>,
    now: Date
  ): Promise<UnmappedQueuePage> {
    await authorizePlatformAdmin(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about the parameters.
    const parsed = parseUnmappedQueueQuery(raw);
    if (parsed.fields) throw invalidQueueQuery(parsed.fields);
    const query = parsed.query;
    const where = query.carrierCode === null ? {} : { carrier_code: query.carrierCode };
    const total = await tx.trackingUnmappedStatus.count({ where });
    const rows = await tx.trackingUnmappedStatus.findMany({
      where,
      // D15: newest seen first; id makes the order total, so pages never overlap or skip.
      orderBy: [{ last_seen_at: 'desc' }, { id: 'asc' }],
      skip: (query.page - 1) * query.pageSize,
      take: query.pageSize,
      select: {
        carrier_code: true,
        raw_status: true,
        first_seen_at: true,
        last_seen_at: true,
        seen_count: true,
        last_reason: true,
      },
    });
    const versions = await loadVersionsInForce(tx, rows, now);
    const items = rows.map((row) => queueItem(row, versions.get(row.carrier_code) ?? [], now));
    return { query, total, items };
  }
}
