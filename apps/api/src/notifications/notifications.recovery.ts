import { HttpStatus } from '@nestjs/common';
import { NotificationChannelEnum, NotificationDeliveryStateEnum, Prisma } from '@prisma/client';
import { maskNotificationEmail } from '@shipde/contracts';
import { AppConfig } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from '../auth/auth.service';
import { assertRecoveryOperator } from './notifications.access';
import {
  decodeDeliveryCursor,
  encodeCursor,
  parseLimit,
  toLowerSeverity,
} from './notifications.paging';

const DELIVERY_STATE_RECOVERY_MAP: Record<string, NotificationDeliveryStateEnum> = {
  UNKNOWN: NotificationDeliveryStateEnum.UNKNOWN,
  DEAD_LETTER: NotificationDeliveryStateEnum.DEAD_LETTER,
};

export async function listAdminRecoverableDeliveries(
  prisma: PrismaService,
  config: AppConfig,
  actor: { userId: string; merchantId: string | null; role: string },
  query: {
    state?: string;
    channel?: string;
    cursor?: string;
    limit?: string | number;
  },
  correlationId: string
) {
  const { merchantId } = await assertRecoveryOperator(prisma, actor);
  const limit = parseLimit(config, query.limit);

  let states: NotificationDeliveryStateEnum[] = [
    NotificationDeliveryStateEnum.UNKNOWN,
    NotificationDeliveryStateEnum.DEAD_LETTER,
  ];
  if (query.state !== undefined && query.state !== '') {
    const mapped = DELIVERY_STATE_RECOVERY_MAP[String(query.state).toUpperCase()];
    if (!mapped) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'state chỉ chấp nhận UNKNOWN hoặc DEAD_LETTER',
        false,
        undefined,
        [{ field: 'state', code: 'INVALID_ENUM', message: 'state không hợp lệ' }]
      );
    }
    states = [mapped];
  }

  const channelParam = (query.channel || 'email').toLowerCase();
  if (channelParam !== 'email') {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'channel chỉ hỗ trợ email cho danh sách khôi phục',
      false,
      undefined,
      [{ field: 'channel', code: 'INVALID_ENUM', message: 'channel phải là email' }]
    );
  }

  const where: Prisma.NotificationChannelDeliveryWhereInput = {
    channel: NotificationChannelEnum.EMAIL,
    state: { in: states },
    notification: { merchant_id: merchantId },
  };

  if (query.cursor) {
    const c = decodeDeliveryCursor(query.cursor);
    const cursorDate = new Date(c.c);
    where.AND = [
      {
        OR: [{ created_at: { lt: cursorDate } }, { created_at: cursorDate, id: { lt: c.i } }],
      },
    ];
  }

  const rows = await prisma.notificationChannelDelivery.findMany({
    where,
    include: {
      notification: {
        include: {
          recipient: { select: { email: true } },
        },
      },
    },
    orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const pageRows = hasMore ? rows.slice(0, limit) : rows;
  const last = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && last ? encodeCursor({ c: last.created_at.toISOString(), i: last.id }) : null;

  return {
    data: {
      items: pageRows.map((row) => ({
        id: row.id,
        notification_id: row.notification_id,
        event_type: row.notification.event_type,
        severity: toLowerSeverity(row.notification.severity),
        title: row.notification.title,
        recipient_email_masked: maskNotificationEmail(row.notification.recipient?.email),
        channel: 'email' as const,
        state: row.state,
        attempts: row.attempts,
        provider_submission_id: row.provider_submission_id,
        provider_message_id: row.provider_message_id,
        last_error_code: row.last_error_code,
        created_at: row.created_at.toISOString(),
        updated_at: row.updated_at.toISOString(),
      })),
      next_cursor: nextCursor,
    },
    meta: { correlation_id: correlationId },
  };
}
