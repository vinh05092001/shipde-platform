import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { SourceOrderListResponse } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { RbacService, isUserActiveStatus } from '../rbac/rbac.service';
import { isSessionExpired } from '../session/session.service';
import type { OrderListQuery } from './order-list-input';
import { listScopeWhere } from './order-list-scope';
import { ORDER_VIEW, inScopeSnapshot, orderScopes } from './order-scope';
import { PII_UNMASK, SUMMARY_SELECT, orderSummary } from './order-view';

type Tx = Prisma.TransactionClient;

/**
 * The reader's session, user and permissions with ordinary reads. A list is read-only: it must not
 * take the row locks `lockAndAuthorizeActor` takes, which would queue every reader behind role edits.
 * Inside the caller's repeatable-read transaction these reads and the order rows share one snapshot.
 */
export async function readActor(tx: Tx, rbac: RbacService, actor: ActorContext) {
  if (actor.sessionId) {
    const session = await tx.deviceSession.findFirst({
      where: { id: actor.sessionId, user_id: actor.userId },
      select: { status: true, expires_at: true, last_active_at: true },
    });
    // Every rule the session guard applies: ACTIVE, before expires_at and not idle too long.
    if (!session || session.status !== 'ACTIVE' || isSessionExpired(session, new Date()))
      throw new CanonicalApiException(
        HttpStatus.UNAUTHORIZED,
        'SESSION_INVALID',
        'Phiên làm việc đã hết hạn hoặc bị thu hồi',
        false,
        'LOGIN'
      );
  }
  const user = await tx.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { status: true, role: true, custom_role_id: true },
  });
  if (!user || !isUserActiveStatus(user.status) || user.role === 'PLATFORM_ADMIN')
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem đơn hàng');
  const snapshot = { ...actor, role: user.role, customRoleId: user.custom_role_id ?? undefined };
  return { snapshot, permissions: new Set(await rbac.getActorPermissions(snapshot, tx)) };
}

function filterWhere(query: OrderListQuery): Prisma.OrderWhereInput {
  return {
    ...(query.source_order_code !== undefined && { order_code: query.source_order_code }),
    ...(query.recipient_phones && { recipient_phone: { in: query.recipient_phones } }),
    ...(query.recipient_name !== undefined && {
      recipient_name: { contains: query.recipient_name, mode: 'insensitive' },
    }),
    created_at: { gte: query.created_from, lt: query.created_before },
  };
}

@Injectable()
export class OrdersListService {
  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(RbacService) private readonly rbac: RbacService
  ) {}

  /**
   * One page of the shop's orders inside the reader's scope, newest first (`created_at`, then `id`:
   * a total order, so over an unchanged set pages never repeat or skip a row; D14). Scope is a
   * predicate of the query, applied before paging.
   */
  async list(
    actor: ActorContext,
    query: OrderListQuery,
    correlationId: string
  ): Promise<SourceOrderListResponse> {
    const merchant_id = actor.merchantId as string;
    let result: { rows: Parameters<typeof orderSummary>[0][]; unmask: boolean };
    try {
      result = await inScopeSnapshot(this.db, async (tx) => {
        const { snapshot, permissions } = await readActor(tx, this.rbac, actor);
        if (!permissions.has(ORDER_VIEW))
          throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền xem đơn hàng');
        // D13: a match would confirm a masked number, so the phone filter needs pii:unmask.
        if (query.recipient_phones && !permissions.has(PII_UNMASK))
          throw new CanonicalApiException(
            403,
            'FORBIDDEN',
            'Cần quyền xem số điện thoại đầy đủ để lọc theo số điện thoại'
          );
        const scope = await listScopeWhere(
          tx,
          merchant_id,
          await orderScopes(tx, snapshot, permissions)
        );
        const rows = scope
          ? await tx.order.findMany({
              where: { AND: [{ merchant_id }, scope, filterWhere(query)] },
              orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
              skip: (query.page - 1) * query.page_size,
              take: query.page_size + 1,
              select: SUMMARY_SELECT,
            })
          : [];
        return { rows, unmask: permissions.has(PII_UNMASK) };
      });
    } catch (err) {
      if (err instanceof CanonicalApiException) throw err;
      throw new CanonicalApiException(
        503,
        'SERVICE_UNAVAILABLE',
        'Chưa tải được danh sách đơn hàng',
        true
      );
    }
    const { rows, unmask } = result;
    return {
      data: rows.slice(0, query.page_size).map((row) => orderSummary(row, unmask)),
      meta: {
        correlation_id: correlationId,
        page: query.page,
        page_size: query.page_size,
        has_more: rows.length > query.page_size,
      },
    };
  }
}
