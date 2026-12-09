import { Inject, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '@prisma/client';
import type { AdminOverview } from '@shipde/contracts';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionUsable } from '../session/session.service';
import { CanonicalApiException } from './auth.service';

const DAY = 86_400_000;

function calendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function overviewQuery(query: Record<string, unknown>) {
  const { from, to, group = 'day', after } = query;
  if (
    !calendarDate(from) ||
    !calendarDate(to) ||
    from > to ||
    Date.parse(to) - Date.parse(from) >= 93 * DAY ||
    (group !== 'day' && group !== 'week' && group !== 'month') ||
    (after !== undefined &&
      (typeof after !== 'string' ||
        !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(after))) ||
    Object.keys(query).some((key) => !['from', 'to', 'group', 'after'].includes(key))
  ) {
    throw new CanonicalApiException(
      400,
      'VALIDATION_ERROR',
      'Kỳ thống kê hoặc trang cửa hàng không hợp lệ'
    );
  }
  return { from, to, group, after };
}

type OverviewActor = { userId: string; sessionId: string };

@Injectable()
export class AdminOverviewService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  overview(actor: OverviewActor, query: Record<string, unknown>) {
    return this.db.$transaction((tx) => readOverview(tx, actor, query), {
      isolationLevel: 'RepeatableRead',
    });
  }
}

async function readOverview(
  tx: Prisma.TransactionClient,
  actor: OverviewActor,
  query: Record<string, unknown>
): Promise<AdminOverview> {
  // Whole-table counts: a slow plan answers 503 instead of holding the pool (delta review P2-2).
  await tx.$executeRaw`SET LOCAL statement_timeout = '5s'`;
  const session = await tx.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId },
    select: {
      merchant_id: true,
      status: true,
      is_revoked: true,
      expires_at: true,
      last_active_at: true,
      user: { select: { role: true, status: true, merchant_id: true } },
    },
  });
  if (!session || !isSessionUsable(session))
    throw new CanonicalApiException(
      401,
      'SESSION_INVALID',
      'Phiên đăng nhập đã hết hạn',
      false,
      'LOGIN'
    );
  if (
    session.merchant_id !== null ||
    session.user.merchant_id !== null ||
    session.user.role !== 'PLATFORM_ADMIN' ||
    !isUserActiveStatus(session.user.status)
  )
    throw new CanonicalApiException(
      403,
      'FORBIDDEN',
      'Chỉ quản trị viên nền tảng được xem tổng quan'
    );

  const { from, to, group, after } = overviewQuery(query);
  const statuses = await tx.merchant.groupBy({ by: ['status'], _count: true });
  const roles = await tx.user.groupBy({ by: ['role'], _count: true });
  const registrations = await tx.$queryRaw<AdminOverview['registrations']>`
    WITH daily AS (
      SELECT (created_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS day, count(*) AS registrations
      FROM merchants
      WHERE created_at >= (${from}::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
        AND created_at < ((${to}::date + 1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh')
      GROUP BY 1
    )
    SELECT to_char(date_trunc(${group}::text, days.day), 'YYYY-MM-DD') AS start,
           coalesce(sum(daily.registrations), 0)::int AS count
    FROM generate_series(${from}::date::timestamp, ${to}::date::timestamp, interval '1 day') AS days(day)
    LEFT JOIN daily ON daily.day = days.day::date
    GROUP BY 1 ORDER BY 1`;
  const shops = await tx.merchant.findMany({
    where: after ? { id: { gt: after } } : {},
    orderBy: { id: 'asc' },
    select: { id: true, name: true },
    take: 11,
  });
  const page = shops.slice(0, 10);
  const shopRoles = await tx.user.groupBy({
    by: ['merchant_id', 'role'],
    _count: true,
    where: { merchant_id: { in: page.map((shop) => shop.id) } },
  });
  return {
    shops_by_status: Object.fromEntries(statuses.map((row) => [row.status, row._count])),
    users_by_role: Object.fromEntries(roles.map((row) => [row.role, row._count])),
    registrations,
    shops: page.map((shop) => ({
      ...shop,
      users_by_role: Object.fromEntries(
        shopRoles.filter((row) => row.merchant_id === shop.id).map((row) => [row.role, row._count])
      ),
    })),
    next_after: shops.length > page.length ? page[page.length - 1].id : null,
  };
}
