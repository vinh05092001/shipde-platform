import { Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { inactivityThreshold } from '../session/session.service';
import { INSPECTABLE_STATUSES, outboxQuery, outboxView } from './outbox-view';

export type PlatformActor = { userId: string; sessionId: string };
type RawQuery = Parameters<typeof outboxQuery>[0];

export function sessionInvalid() {
  return new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên đăng nhập đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
}

function forbidden() {
  return new CanonicalApiException(
    403,
    'FORBIDDEN',
    'Chỉ quản trị viên nền tảng mới xem được hàng đợi hệ thống'
  );
}

/**
 * D1: ordinary reads (no FOR UPDATE) of the session and user inside the caller's transaction. The session
 * rules match SessionService: ACTIVE, not revoked, not past expiry or the inactivity limit.
 */
export async function authorizePlatformAdmin(tx: Prisma.TransactionClient, actor: PlatformActor) {
  const now = new Date();
  const session = await tx.deviceSession.findFirst({
    where: {
      id: actor.sessionId,
      user_id: actor.userId,
      status: 'ACTIVE',
      is_revoked: false,
      expires_at: { gt: now },
      last_active_at: { gt: inactivityThreshold(now) },
    },
    select: { id: true },
  });
  if (!session) throw sessionInvalid();
  const user = await tx.user.findUnique({
    where: { id: actor.userId },
    select: { role: true, status: true, merchant_id: true },
  });
  const admin =
    user?.role === 'PLATFORM_ADMIN' && user.merchant_id === null && isUserActiveStatus(user.status);
  if (!admin) throw forbidden();
}

/** Read-only outbox queue inspection for Ship Dễ platform operators (FEAT-ADM-02 A1). */
@Injectable()
export class AdminJobsService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  /** Database failures propagate unchanged: the module filter logs their class and answers 503. */
  async listOutbox(actor: PlatformActor, raw: RawQuery) {
    // D2: one snapshot, so the role check, the counts and the page agree with each other.
    return this.db.$transaction((tx) => this.read(tx, actor, raw), {
      isolationLevel: 'RepeatableRead',
    });
  }

  private async read(tx: Prisma.TransactionClient, actor: PlatformActor, raw: RawQuery) {
    await authorizePlatformAdmin(tx, actor);
    // Validated only after authorization, so a non-operator learns nothing about the parameters.
    const q = outboxQuery(raw);
    const grouped = await tx.outboxEvent.groupBy({
      by: ['status'],
      where: { status: { in: [...INSPECTABLE_STATUSES] } },
      _count: { _all: true },
    });
    const counts = { PENDING: 0, PROCESSING: 0, FAILED: 0 };
    for (const g of grouped) {
      if (g.status === 'PENDING' || g.status === 'PROCESSING' || g.status === 'FAILED')
        counts[g.status] = g._count._all;
    }
    // Oldest due work first, served by the (status, scheduled_at) index; id breaks ties.
    const rows = await tx.outboxEvent.findMany({
      where: { status: q.status },
      select: {
        id: true,
        event_type: true,
        status: true,
        attempts: true,
        prior_attempts: true,
        last_error: true,
        correlation_id: true,
        created_at: true,
        scheduled_at: true,
      },
      orderBy: [{ scheduled_at: 'asc' }, { id: 'asc' }],
      skip: (q.page - 1) * q.page_size,
      take: q.page_size,
    });
    const items = rows.map((r) => outboxView({ ...r, status: q.status }));
    return { query: q, items, counts, total: counts[q.status] };
  }
}
