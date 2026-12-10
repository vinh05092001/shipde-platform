import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { RoleDashboard } from '@shipde/contracts';
import {
  ORDER_VIEW,
  inScopeSnapshot,
  orderInScope,
  orderOrigins,
  orderScopes,
  type OrderScopes,
} from '../orders/order-scope';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService } from '../rbac/rbac.service';
import { readTrackingActor } from '../tracking/tracking-actor';
import {
  EXCEPTIONS_PERMISSION,
  RETURNS_PERMISSION,
  exceptionsSection,
  optionalSection,
  returnsSection,
} from './dashboard-sections';

/** D3: the orders section needs the matrix "View/create source order" read; no new permission. */
export const DASHBOARD_PERMISSION = ORDER_VIEW;
/** D2: the business day is the Vietnam calendar day (UTC+7, no daylight saving). */
export const TIME_ZONE = 'Asia/Ho_Chi_Minh';
const OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEK_DAYS = 7;
const DENIED = 'Bạn không có quyền xem tổng quan đơn hàng';

/**
 * D2: the business date and the windows of today and the last 7 days. Each runs from its start
 * of day up to and including `now` (the snapshot clock), so a timestamp later than the evaluation
 * instant, even on the same day, is never counted.
 */
export function businessWindows(now: Date) {
  const todayStart = Math.floor((now.getTime() + OFFSET_MS) / DAY_MS) * DAY_MS - OFFSET_MS;
  return {
    date: new Date(todayStart + OFFSET_MS).toISOString().slice(0, 10),
    today: { gte: new Date(todayStart), lte: now },
    week: { gte: new Date(todayStart - (WEEK_DAYS - 1) * DAY_MS), lte: now },
  };
}

type Window = { gte: Date; lte: Date };
/** A closed day: from its 00:00 up to, not including, the next day's 00:00. */
type DayWindow = { gte: Date; lt: Date };

/**
 * D21: the six whole days before today, oldest first, each from its Vietnam 00:00 up to (not
 * including) the next 00:00. With today's window they partition the last-7-days window exactly.
 */
export function pastDayWindows(now: Date): DayWindow[] {
  const todayStart = businessWindows(now).today.gte.getTime();
  return Array.from({ length: WEEK_DAYS - 1 }, (_, i) => {
    const start = todayStart - (WEEK_DAYS - 1 - i) * DAY_MS;
    return { gte: new Date(start), lt: new Date(start + DAY_MS) };
  });
}

/**
 * FEAT-DASH-01 A1 + A2: today's source-order counts inside the caller's order read scope, and the
 * exception and return sections for callers who also hold those reads (D7).
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  async read(actor: ActorContext): Promise<{ view: RoleDashboard; evaluated_at: string }> {
    // D4: one RepeatableRead snapshot, so session, grants, shop rows, orders and clock agree.
    return inScopeSnapshot(this.db, (tx) => this.snapshot(tx, actor));
  }

  private async snapshot(tx: Prisma.TransactionClient, sessionActor: ActorContext) {
    const { actor, permissions } = await readTrackingActor(
      tx,
      this.rbac,
      sessionActor,
      DASHBOARD_PERMISSION,
      DENIED
    );
    const [{ now }] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const windows = businessWindows(now);
    const scopes = await orderScopes(tx, actor, permissions);
    const created_today = await this.count(tx, actor.merchantId, scopes, windows.today);
    const created_last_7_days = await this.count(tx, actor.merchantId, scopes, windows.week);
    // D21: one count per earlier day under the same scope rule, then today's own count last.
    const created_by_day: number[] = [];
    for (const day of pastDayWindows(now))
      created_by_day.push(await this.count(tx, actor.merchantId, scopes, day));
    created_by_day.push(created_today);
    const input = { tx, merchant_id: actor.merchantId, scopes, now, today: windows.today };
    const view: RoleDashboard = {
      business_date: windows.date,
      time_zone: TIME_ZONE,
      scope: scopes.tenantWide ? 'SHOP' : 'GRANTED',
      orders: { created_today, created_last_7_days, created_by_day },
      exceptions: await optionalSection(permissions, EXCEPTIONS_PERMISSION, () =>
        exceptionsSection(input)
      ),
      returns: await optionalSection(permissions, RETURNS_PERMISSION, () => returnsSection(input)),
    };
    return { view, evaluated_at: now.toISOString() };
  }

  /**
   * D5: counts the shop's orders created in the window that the merged order read rule lets the
   * caller see. A tenant-wide reader counts every order; anyone else counts per stored origin, each
   * origin resolved to shop rows exactly as a single order read resolves it.
   */
  private async count(
    tx: Prisma.TransactionClient,
    merchant_id: string,
    s: OrderScopes,
    w: Window | DayWindow
  ) {
    const where = { merchant_id, created_at: w };
    if (s.tenantWide) return tx.order.count({ where });
    const groups = await tx.order.groupBy({
      by: ['branch_id', 'warehouse_id'],
      where,
      _count: { _all: true },
    });
    const origins = await orderOrigins(tx, merchant_id, groups);
    return groups.reduce(
      (sum, group, i) => (orderInScope(s, origins[i]) ? sum + group._count._all : sum),
      0
    );
  }
}
