import { Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { ExceptionOutcomeMetrics } from '@shipde/contracts';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderScopes,
  type ScopeGrant,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { outcomeMetrics, type OutcomeGroup } from './exception-outcomes-metrics';
import {
  formatMicros,
  parseWindowQuery,
  resolveWindow,
  splitMicros,
  type Micros,
} from './exception-outcomes-window';
import { CanonicalApiException } from '../auth/auth.service';

/** RBAC matrix "Track/view exceptions" (Finance holds it as view); no new permission. */
export const OUTCOME_PERMISSION = 'shipment:track_exceptions';
/** Distinct (branch, warehouse, type, status) groups one read may fold; more fails closed. */
export const MAX_GROUPS = 5000;

type Ref = string | null;
type Dimension = { table: 'branches' | 'warehouses'; column: 'branch_id' | 'warehouse_id' };
const BRANCH: Dimension = { table: 'branches', column: 'branch_id' };
const WAREHOUSE: Dimension = { table: 'warehouses', column: 'warehouse_id' };

/**
 * SQL twin of `orderOrigin` for one stored case reference: the shop row with exactly that id, else
 * the shop row with exactly that code; NULL when none matches (never in a specific grant).
 */
function originSql(merchant_id: string, { table, column }: Dimension) {
  const rows = Prisma.raw(table);
  const ref = Prisma.raw(`exception_cases.${column}`);
  return Prisma.sql`coalesce(
    (SELECT r.id FROM ${rows} r WHERE r.merchant_id = ${merchant_id}::uuid AND r.id::text = ${ref}),
    (SELECT r.id FROM ${rows} r WHERE r.merchant_id = ${merchant_id}::uuid AND r.code = ${ref}
      ORDER BY r.id LIMIT 1))`;
}

/** SQL twin of `allows`: an absent reference passes; '*' covers all; else the row must be granted. */
function grantSql(merchant_id: string, grant: ScopeGrant, dim: Dimension) {
  const ref = Prisma.raw(`exception_cases.${dim.column}`);
  if (grant.all) return Prisma.sql`TRUE`;
  if (grant.ids.length === 0) return Prisma.sql`${ref} IS NULL`;
  return Prisma.sql`(${ref} IS NULL
    OR coalesce(${originSql(merchant_id, dim)} = ANY(${grant.ids}::uuid[]), false))`;
}

/** SQL twin of `orderInScope`, applied before grouping and the group limit (D6). */
function scopeSql(merchant_id: string, scopes: OrderScopes) {
  if (scopes.tenantWide) return Prisma.sql`TRUE`;
  return Prisma.sql`(exception_cases.branch_id IS NOT NULL OR exception_cases.warehouse_id IS NOT NULL)
         AND ${grantSql(merchant_id, scopes.branches, BRANCH)}
         AND ${grantSql(merchant_id, scopes.warehouses, WAREHOUSE)}`;
}

/** FEAT-EXC-05 A1: rescue success, time to outcome and prevented returns over a creation window. */
@Injectable()
export class ExceptionOutcomesService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /** One RepeatableRead snapshot: session, grants, scope rows, cases and clock agree (D6). */
  read(actor: ActorContext, url: string) {
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, url));
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, url: string) {
    // Permission and session are decided before the query string is looked at.
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      OUTCOME_PERMISSION
    );
    const query = parseWindowQuery(url);
    // The snapshot clock at full microsecond precision (a JS Date would drop the last 3 digits).
    const [{ now }] = await tx.$queryRaw<{ now: Micros }[]>`
      SELECT (extract(epoch FROM now()) * 1000000)::bigint AS now`;
    const { from, last, window } = resolveWindow(query, now);
    const lo = splitMicros(from);
    const hi = splitMicros(last);
    const merchant_id = actor.merchantId;
    // Scope is decided before the group limit, in the same query: cases the caller may not read
    // never count toward MAX_GROUPS, so they cannot change the answer (200 or WINDOW_TOO_BROAD).
    const scopes = await orderScopes(tx, actor, permissions);
    // D1: cohort by creation time; time to outcome is updated_at minus created_at, never negative.
    const groups = await tx.$queryRaw<OutcomeGroup[]>`
      SELECT branch_id, warehouse_id,
             exception_type::text AS exception_type, status::text AS status,
             count(*)::bigint AS cases,
             coalesce(sum(floor(greatest(extract(epoch FROM updated_at - created_at), 0))), 0)::bigint
               AS seconds
        FROM exception_cases
       WHERE merchant_id = ${merchant_id}::uuid
         AND created_at >= to_timestamp(${lo.seconds}::bigint) + ${lo.micros}::int * interval '1 microsecond'
         AND created_at <= to_timestamp(${hi.seconds}::bigint) + ${hi.micros}::int * interval '1 microsecond'
         AND ${scopeSql(merchant_id, scopes)}
       GROUP BY branch_id, warehouse_id, exception_type, status
       LIMIT ${MAX_GROUPS + 1}`;
    if (groups.length > MAX_GROUPS)
      throw new CanonicalApiException(
        400,
        'VALIDATION_ERROR',
        'Khoảng thời gian có quá nhiều nhóm dữ liệu',
        false,
        undefined,
        [{ field: 'from', code: 'WINDOW_TOO_BROAD', message: 'Thu hẹp khoảng thời gian' }]
      );
    // The same rule, decided again per group with `orderInScope` itself, so the answer never rests on
    // the SQL twin alone.
    const visible = await this.inScope(tx, merchant_id, scopes, groups);
    const data: ExceptionOutcomeMetrics = {
      window,
      ...outcomeMetrics(visible),
    };
    return { data, evaluated_at: formatMicros(now) };
  }

  /**
   * D6: the merged order read rule on each case's own branch and warehouse. Each distinct stored
   * reference is resolved once with `orderOrigin`, then every group is decided by `orderInScope`.
   */
  private async inScope(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scopes: OrderScopes,
    groups: OutcomeGroup[]
  ) {
    if (scopes.tenantWide) return groups;
    const branches = new Map<string, Ref>();
    const warehouses = new Map<string, Ref>();
    for (const g of groups) {
      if (g.branch_id !== null && !branches.has(g.branch_id)) {
        const origin = { branch_id: g.branch_id, warehouse_id: null };
        branches.set(g.branch_id, (await orderOrigin(tx, merchant_id, origin)).branch_id);
      }
      if (g.warehouse_id !== null && !warehouses.has(g.warehouse_id)) {
        const origin = { branch_id: null, warehouse_id: g.warehouse_id };
        warehouses.set(g.warehouse_id, (await orderOrigin(tx, merchant_id, origin)).warehouse_id);
      }
    }
    const resolved = (map: Map<string, Ref>, ref: Ref) =>
      ref === null ? null : (map.get(ref) as Ref);
    return groups.filter((g) =>
      orderInScope(scopes, {
        branch_id: resolved(branches, g.branch_id),
        warehouse_id: resolved(warehouses, g.warehouse_id),
      })
    );
  }
}
