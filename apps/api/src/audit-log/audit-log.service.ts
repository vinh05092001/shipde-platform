import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuditLogItem } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { authorizeAuditReader } from './audit-log-actor';
import { projectChanges } from './audit-log-changes';
import {
  decodeCursor,
  encodeCursor,
  isUuid,
  type AuditInstant,
  type AuditLogBoundary,
  type AuditLogQuery,
} from './audit-log-query';

/**
 * One stored row as read. Free text, IP and actor label are never selected (D5); the snapshots are
 * read only to pass through the per-type allowlist (A2 D8).
 */
export interface RecordedAuditRow {
  id: string;
  occurred_at: string;
  action: string;
  entity_type: string;
  entity_id: string;
  user_id: string | null;
  old_value: unknown;
  new_value: unknown;
}

export interface AuditLogPage {
  items: AuditLogItem[];
  next_cursor: string | null;
}

/**
 * Closed projection. Some writers store a client-supplied or descriptive entity ID (an attachment's
 * typed ID, a draft form key) and a non-user actor (`system`), so only UUIDs are disclosed (D5).
 */
export function projectAuditRow(row: RecordedAuditRow): AuditLogItem {
  return {
    id: row.id,
    occurred_at: row.occurred_at,
    action: row.action,
    entity_type: row.entity_type,
    entity_id: isUuid(row.entity_id) ? row.entity_id.toLowerCase() : null,
    actor_user_id: isUuid(row.user_id) ? row.user_id.toLowerCase() : null,
    ...projectChanges(row.entity_type, row.old_value, row.new_value),
  };
}

/**
 * A range bound as a UTC timestamptz built from whole epoch seconds plus microseconds (A2 D9). The
 * request text never reaches SQL: PostgreSQL rejects offsets beyond 15 hours and BC/low-year text
 * that RFC 3339 allows, while to_timestamp of a whole number is exact for every accepted instant.
 */
function utcInstant({ micros }: AuditInstant) {
  const fraction = ((micros % 1_000_000n) + 1_000_000n) % 1_000_000n;
  const seconds = (micros - fraction) / 1_000_000n;
  return Prisma.sql`(to_timestamp(${seconds}::bigint) + ${fraction}::integer * interval '1 microsecond')`;
}

function boundaryClause(after: AuditLogBoundary | null) {
  if (!after) return Prisma.empty;
  return Prisma.sql`AND (created_at, id) < (${after.time}::timestamptz, ${after.id}::uuid)`;
}

@Injectable()
export class AuditLogService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** Authorization and the page are read in one snapshot, with ordinary reads only (D3). */
  async list(actor: ActorContext, query: AuditLogQuery): Promise<AuditLogPage> {
    return this.prisma.$transaction(
      async (tx) => {
        const shop = await authorizeAuditReader(tx, this.rbac, actor);
        return readPage(tx, shop, query);
      },
      { isolationLevel: 'RepeatableRead' }
    );
  }
}

export async function readPage(
  tx: Prisma.TransactionClient,
  shop: string,
  query: AuditLogQuery
): Promise<AuditLogPage> {
  const after = decodeCursor(shop, query);
  const entityType =
    query.entityType === null ? Prisma.empty : Prisma.sql`AND entity_type = ${query.entityType}`;
  const action = query.action === null ? Prisma.empty : Prisma.sql`AND action = ${query.action}`;
  const from =
    query.from === null ? Prisma.empty : Prisma.sql`AND created_at >= ${utcInstant(query.from)}`;
  const to =
    query.to === null ? Prisma.empty : Prisma.sql`AND created_at < ${utcInstant(query.to)}`;
  // Platform rows (null merchant) never match. timestamptz keeps microseconds, so the cursor carries
  // them: a millisecond boundary could skip a row. (merchant_id, created_at) serves the order (D4).
  const rows = await tx.$queryRaw<RecordedAuditRow[]>`
    SELECT id::text AS id, action, entity_type, entity_id, user_id, old_value, new_value,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at
      FROM audit_logs
     WHERE merchant_id = ${shop}::uuid
       ${entityType}
       ${action}
       ${from}
       ${to}
       ${boundaryClause(after)}
     ORDER BY created_at DESC, id DESC
     LIMIT ${query.limit + 1}`;
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    items: page.map(projectAuditRow),
    next_cursor:
      rows.length > query.limit && last
        ? encodeCursor(shop, query, { time: last.occurred_at, id: last.id })
        : null,
  };
}
