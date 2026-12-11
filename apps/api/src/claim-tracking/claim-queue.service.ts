import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalPermissionCode, type components } from '@shipde/contracts';
import { recordScopeWhere } from '../claim-evidence/claim-evidence-scope';
import { assigneeNames } from '../exceptions/exceptions-people';
import { inScopeSnapshot, orderScopes } from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { queueQuery } from './claim-queue-input';
import { vndOut } from './claim-tracking-state';

export const QUEUE_PERMISSION = CanonicalPermissionCode.SHIPMENT_TRACK_EXCEPTIONS;
type Tx = Prisma.TransactionClient;
type Query = ReturnType<typeof queueQuery>;
type ListData = components['schemas']['ClaimQueueListResponse']['data'];
type SummaryData = components['schemas']['ClaimQueueSummaryResponse']['data'];

// PostgreSQL converts each midnight independently, including a short or long day in the shop's zone.
async function creationRange(tx: Tx, merchant_id: string, q: Query) {
  if (!q.created_from && !q.created_to) return undefined;
  const [bounds] = await tx.$queryRaw<{ start_at: Date | null; end_at: Date | null }[]>`
    SELECT (${q.created_from ?? null}::date)::timestamp AT TIME ZONE timezone AS start_at,
           (${q.created_to ?? null}::date + 1)::timestamp AT TIME ZONE timezone AS end_at
    FROM merchants WHERE id = ${merchant_id}::uuid`;
  return { gte: bounds.start_at ?? undefined, lt: bounds.end_at ?? undefined };
}

async function summary(tx: Tx, where: Prisma.ClaimWhereInput): Promise<SummaryData> {
  const counts = await tx.claim.groupBy({ by: ['status'], where, _count: { _all: true } });
  const by_status = { DRAFT: 0, SUBMITTED: 0, IN_REVIEW: 0, ACCEPTED: 0, REJECTED: 0, CLOSED: 0 };
  let total = 0;
  for (const row of counts) {
    by_status[row.status] = row._count._all;
    total += row._count._all;
  }
  return { total, by_status };
}

const SORT_ORDER = {
  'updated_at:desc': { updated_at: 'desc' },
  'created_at:desc': { created_at: 'desc' },
  'carrier_deadline:asc': { deadline_at: { sort: 'asc', nulls: 'last' } },
} satisfies Record<Query['sort'], Prisma.ClaimOrderByWithRelationInput>;

@Injectable()
export class ClaimQueueService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  read(session: ActorContext, raw: Record<string, unknown>, mode: 'list' | 'summary') {
    return inScopeSnapshot(this.db, async (tx) => {
      const { actor, permissions } = await readTrackingActor(
        tx,
        this.rbac,
        session,
        QUEUE_PERMISSION,
        'Bạn không có quyền xem khiếu nại'
      );
      const merchant_id = actor.merchantId;
      const q = queueQuery(raw, mode);
      const scopes = await orderScopes(tx, actor, permissions);
      const recordScope = await recordScopeWhere(tx, merchant_id, scopes);
      // CLM-04 D1/D9: a restricted actor also needs a named origin on the shipment. A claim
      // without its own location inherits that shipment. Search permission never widens a grant.
      const locatedScope =
        scopes.branches.all && scopes.warehouses.all
          ? {}
          : {
              ...recordScope,
              OR: [{ warehouse_id: { not: null } }, { branch_id: { not: null } }],
            };
      const where: Prisma.ClaimWhereInput = {
        merchant_id,
        ...recordScope,
        shipment: { merchant_id, ...locatedScope, carrier_code: q.carrier },
        claim_type: q.type,
        status: q.status,
        assigned_to: q.assignee_id,
        created_at: await creationRange(tx, merchant_id, q),
        ...(q.q && { OR: [{ carrier_ticket: q.q }, { shipment: { tracking_code: q.q } }] }),
      };
      if (mode === 'summary') return summary(tx, where);

      const total = await tx.claim.count({ where });
      const rows = await tx.claim.findMany({
        where,
        orderBy: [SORT_ORDER[q.sort], { id: 'asc' }],
        take: q.page_size,
        skip: (q.page - 1) * q.page_size,
        select: {
          id: true,
          claim_type: true,
          status: true,
          assigned_to: true,
          carrier_ticket: true,
          requested_amount: true,
          accepted_amount: true,
          created_at: true,
          updated_at: true,
          deadline_at: true,
          shipment: { select: { tracking_code: true, carrier_code: true } },
        },
      });
      const names = await assigneeNames(
        tx,
        merchant_id,
        rows.map((r) => r.assigned_to)
      );
      const attachments = rows.length
        ? await tx.attachment.groupBy({
            by: ['entity_id'],
            _count: { _all: true },
            where: {
              merchant_id,
              entity_type: 'CLAIM',
              entity_id: { in: rows.map((r) => r.id) },
              status: 'ACTIVE',
              deleted_at: null,
              ...locatedScope,
            },
          })
        : [];
      const counts = new Map(attachments.map((r) => [r.entity_id, r._count._all]));
      const items = rows.map((r) => ({
        id: r.id,
        ...r.shipment,
        claim_type: r.claim_type,
        status: r.status,
        carrier_ticket: r.carrier_ticket,
        requested_amount: vndOut(r.requested_amount),
        accepted_amount: vndOut(r.accepted_amount),
        assignee_display_name: r.assigned_to ? (names[r.assigned_to] ?? null) : null,
        evidence_count: counts.get(r.id) ?? 0,
        created_at: r.created_at.toISOString(),
        updated_at: r.updated_at.toISOString(),
        deadline_at: r.deadline_at?.toISOString() ?? null,
      }));
      return { items, page: q.page, page_size: q.page_size, total } satisfies ListData;
    });
  }
}
