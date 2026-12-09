import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { CarrierPerformance } from '@shipde/contracts';
import { effectiveAccess } from '../auth/shop-entitlement';
import { CanonicalApiException } from '../auth/auth.service';
import {
  inScopeSnapshot,
  orderInScope,
  orderOrigin,
  orderScopes,
  type OrderOrigin,
  type OrderScopes,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import { performanceRows, type PerformanceGroup } from './carrier-performance-view';
import { TIME_ZONE, reportWindow, type ReportWindow } from './carrier-performance-window';

/** D2: RBAC matrix "Track/view exceptions"; no new permission. */
export const PERFORMANCE_PERMISSION = 'shipment:track_exceptions';
const DENIED = 'Bạn không có quyền xem hiệu suất hãng vận chuyển';

/** Raw aggregate row: a carrier, a stored origin and a status; sums arrive as decimal text. */
type RawGroup = Omit<PerformanceGroup, 'charged_total' | 'quoted_of_charged'> &
  OrderOrigin & { charged_total: string; quoted_of_charged: string };

/** FEAT-DASH-02 A1: per-carrier volume, outcomes, exceptions and cost inside the caller's scope. */
@Injectable()
export class CarrierPerformanceService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext, query: unknown) {
    // D6: one RepeatableRead snapshot, so session, grants, shop rows, shipments and clock agree.
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor, query));
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext, query: unknown) {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      PERFORMANCE_PERMISSION
    ).catch((err: unknown) => {
      if (err instanceof CanonicalApiException && err.getStatus() === 403)
        throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
      throw err;
    });
    if (!(await effectiveAccess(tx, actor.merchantId)).enabled)
      throw new CanonicalApiException(403, 'FORBIDDEN', DENIED);
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    // Parameters are checked only after the permission, so a refused caller learns nothing more.
    const window = reportWindow(query, now);
    const scopes = await orderScopes(tx, actor, permissions);
    const groups = await this.groups(tx, actor.merchantId, window);
    const visible = await this.inScope(tx, actor.merchantId, scopes, groups);
    const view: CarrierPerformance = {
      from: window.from,
      to: window.to,
      time_zone: TIME_ZONE,
      scope: scopes.tenantWide ? 'SHOP' : 'GRANTED',
      carriers: performanceRows(visible),
    };
    return { view, evaluated_at: now.toISOString() };
  }

  /**
   * D4: the shop's non-draft shipments created in the window, grouped by carrier, stored origin and
   * status. Exception cases count only through this shop's own shipment; sums are cast to text so
   * no VND value is rounded on the way.
   */
  private groups(tx: Prisma.TransactionClient, merchant_id: string, w: ReportWindow) {
    return tx.$queryRaw<RawGroup[]>`
      SELECT s.carrier_code::text AS carrier_code, s.current_status::text AS status,
        s.branch_id, s.warehouse_id,
        count(*)::int AS shipments,
        (count(*) FILTER (WHERE EXISTS (
          SELECT 1 FROM exception_cases e
          WHERE e.shipment_id = s.id AND e.merchant_id = s.merchant_id)))::int AS with_exception,
        count(s.charged_fee)::int AS charged_shipments,
        (count(*) FILTER (WHERE s.quoted_fee < 0 OR s.charged_fee < 0))::int AS negative_fees,
        coalesce(sum(s.charged_fee), 0)::text AS charged_total,
        coalesce(sum(s.quoted_fee) FILTER (WHERE s.charged_fee IS NOT NULL), 0)::text
          AS quoted_of_charged
      FROM shipments s
      WHERE s.merchant_id = ${merchant_id}::uuid
        AND s.created_at >= ${w.start.toISOString()}::timestamptz
        AND s.created_at < ${w.end.toISOString()}::timestamptz
        AND s.current_status::text <> 'DRAFT'
      GROUP BY s.carrier_code, s.current_status, s.branch_id, s.warehouse_id`;
  }

  /**
   * D6: keeps the groups the merged order read rule lets the caller see. A tenant-wide reader keeps
   * all; anyone else has each distinct stored origin resolved to shop rows exactly as a single
   * shipment read resolves it (`orderOrigin`), then judged by `orderInScope`.
   */
  private async inScope(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    scopes: OrderScopes,
    groups: RawGroup[]
  ): Promise<PerformanceGroup[]> {
    const decided = new Map<string, boolean>();
    const kept: PerformanceGroup[] = [];
    for (const g of groups) {
      const key = JSON.stringify([g.branch_id, g.warehouse_id]);
      let visible = scopes.tenantWide || decided.get(key);
      if (visible === undefined) {
        visible = orderInScope(scopes, await orderOrigin(tx, merchant_id, g));
        decided.set(key, visible);
      }
      if (visible)
        kept.push({
          carrier_code: g.carrier_code,
          status: g.status,
          shipments: g.shipments,
          with_exception: g.with_exception,
          charged_shipments: g.charged_shipments,
          negative_fees: g.negative_fees,
          charged_total: BigInt(g.charged_total),
          quoted_of_charged: BigInt(g.quoted_of_charged),
        });
    }
    return kept;
  }
}
