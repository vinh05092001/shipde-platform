import { Injectable, Inject, HttpStatus } from '@nestjs/common';
import { NotificationSeverityEnum, NotificationStatusEnum, Prisma } from '@prisma/client';
import {
  ALL_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_MATRIX_RULES,
  NotificationEventType,
  RedeliverNotificationDeliveryRequest,
} from '@shipde/contracts';
import { type AppConfig } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import { CanonicalApiException } from '../auth/auth.service';
import { assertRecipientSession } from './notifications.access';
import {
  UUID_REGEX,
  decodeNotificationCursor,
  encodeCursor,
  parseLimit,
  toLowerSeverity,
} from './notifications.paging';
import { listAdminRecoverableDeliveries } from './notifications.recovery';
import { redeliverNotificationDelivery } from './notifications.redeliver';

const SEVERITY_PARAM_MAP: Record<string, NotificationSeverityEnum> = {
  critical: NotificationSeverityEnum.CRITICAL,
  high: NotificationSeverityEnum.HIGH,
  medium: NotificationSeverityEnum.MEDIUM,
};

const STATUS_PARAM_MAP: Record<string, NotificationStatusEnum> = {
  ACTIVE: NotificationStatusEnum.ACTIVE,
  RESOLVED: NotificationStatusEnum.RESOLVED,
};

@Injectable()
export class NotificationsService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig
  ) {}

  async listNotifications(
    actor: { userId: string; merchantId: string | null; role: string },
    query: {
      cursor?: string;
      limit?: string | number;
      unread_only?: string | boolean;
      severity?: string;
      status?: string;
      event_type?: string;
    },
    correlationId: string
  ) {
    const { userId, merchantId } = await assertRecipientSession(this.prisma, actor);
    const limit = parseLimit(this.config, query.limit);

    let unreadOnly = false;
    if (query.unread_only !== undefined && query.unread_only !== '') {
      if (query.unread_only === true || query.unread_only === 'true') {
        unreadOnly = true;
      } else if (query.unread_only === false || query.unread_only === 'false') {
        unreadOnly = false;
      } else {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'unread_only phải là true hoặc false',
          false,
          undefined,
          [{ field: 'unread_only', code: 'INVALID_BOOLEAN', message: 'unread_only không hợp lệ' }]
        );
      }
    }

    let severityFilter: NotificationSeverityEnum | undefined;
    if (query.severity !== undefined && query.severity !== '') {
      const mapped = SEVERITY_PARAM_MAP[String(query.severity).toLowerCase()];
      if (!mapped) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'severity phải là critical, high hoặc medium',
          false,
          undefined,
          [{ field: 'severity', code: 'INVALID_ENUM', message: 'severity không hợp lệ' }]
        );
      }
      severityFilter = mapped;
    }

    let statusFilter: NotificationStatusEnum | undefined;
    if (query.status !== undefined && query.status !== '') {
      const mapped = STATUS_PARAM_MAP[String(query.status).toUpperCase()];
      if (!mapped) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'status phải là ACTIVE hoặc RESOLVED',
          false,
          undefined,
          [{ field: 'status', code: 'INVALID_ENUM', message: 'status không hợp lệ' }]
        );
      }
      statusFilter = mapped;
    }

    let eventTypeFilter: NotificationEventType | undefined;
    // An empty value is refused too: the contract allows only omission or a known event type.
    if (query.event_type !== undefined) {
      eventTypeFilter = ALL_NOTIFICATION_EVENT_TYPES.find((type) => type === query.event_type);
      if (!eventTypeFilter) {
        throw new CanonicalApiException(
          HttpStatus.BAD_REQUEST,
          'VALIDATION_ERROR',
          'event_type không hợp lệ',
          false,
          undefined,
          [{ field: 'event_type', code: 'INVALID_ENUM', message: 'event_type không hợp lệ' }]
        );
      }
    }

    const where: Prisma.NotificationWhereInput = {
      merchant_id: merchantId,
      recipient_user_id: userId,
      ...(unreadOnly ? { read_at: null } : {}),
      ...(severityFilter ? { severity: severityFilter } : {}),
      ...(statusFilter ? { status: statusFilter } : {}),
      ...(eventTypeFilter ? { event_type: eventTypeFilter } : {}),
    };

    if (query.cursor) {
      const c = decodeNotificationCursor(query.cursor);
      const cursorDate = new Date(c.c);
      where.AND = [
        {
          OR: [
            { severity_rank: { lt: c.r } },
            { severity_rank: c.r, created_at: { lt: cursorDate } },
            { severity_rank: c.r, created_at: cursorDate, id: { lt: c.i } },
          ],
        },
      ];
    }

    const rows = await this.prisma.notification.findMany({
      where,
      orderBy: [{ severity_rank: 'desc' }, { created_at: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });

    const hasMore = rows.length > limit;
    const pageRows = hasMore ? rows.slice(0, limit) : rows;
    const last = pageRows[pageRows.length - 1];
    const nextCursor =
      hasMore && last
        ? encodeCursor({
            r: last.severity_rank,
            c: last.created_at.toISOString(),
            i: last.id,
          })
        : null;

    return {
      data: {
        items: pageRows.map((row) => {
          const rule = NOTIFICATION_MATRIX_RULES[row.event_type as NotificationEventType];
          return {
            id: row.id,
            event_type: row.event_type,
            event_label: rule ? rule.label : row.event_type,
            severity: toLowerSeverity(row.severity),
            title: row.title,
            body: row.body,
            source_type: row.source_type,
            source_id: row.source_id,
            group_key: row.group_key,
            digest_count: row.digest_count,
            link_path: row.link_path,
            status: row.status,
            read_at: row.read_at ? row.read_at.toISOString() : null,
            resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
            created_at: row.created_at.toISOString(),
          };
        }),
        next_cursor: nextCursor,
      },
      meta: { correlation_id: correlationId },
    };
  }

  async getUnreadCount(
    actor: { userId: string; merchantId: string | null; role: string },
    correlationId: string
  ) {
    const { userId, merchantId } = await assertRecipientSession(this.prisma, actor);
    const unreadCount = await this.prisma.notification.count({
      where: {
        merchant_id: merchantId,
        recipient_user_id: userId,
        read_at: null,
      },
    });
    return {
      data: { unread_count: unreadCount },
      meta: { correlation_id: correlationId },
    };
  }

  async markRead(
    actor: { userId: string; merchantId: string | null; role: string },
    notificationId: string,
    correlationId: string
  ) {
    const { userId, merchantId } = await assertRecipientSession(this.prisma, actor);
    if (!UUID_REGEX.test(notificationId)) {
      throw new CanonicalApiException(
        HttpStatus.BAD_REQUEST,
        'VALIDATION_ERROR',
        'ID thông báo không hợp lệ',
        false,
        undefined,
        [{ field: 'id', code: 'INVALID_UUID', message: 'id phải là UUID hợp lệ' }]
      );
    }

    const existing = await this.prisma.notification.findFirst({
      where: {
        id: notificationId,
        merchant_id: merchantId,
        recipient_user_id: userId,
      },
    });

    // D6: identical 404 NOT_FOUND for absent, other-tenant, other-recipient or deleted rows
    if (!existing) {
      throw new CanonicalApiException(
        HttpStatus.NOT_FOUND,
        'NOT_FOUND',
        'Không tìm thấy thông báo'
      );
    }

    const now = new Date();
    // Atomic idempotent read transition (read never implies domain resolution)
    if (!existing.read_at) {
      await this.prisma.notification.updateMany({
        where: {
          id: notificationId,
          merchant_id: merchantId,
          recipient_user_id: userId,
          read_at: null,
        },
        data: { read_at: now },
      });
    }

    const fresh = await this.prisma.notification.findFirstOrThrow({
      where: {
        id: notificationId,
        merchant_id: merchantId,
        recipient_user_id: userId,
      },
    });

    return {
      data: {
        id: fresh.id,
        status: fresh.status,
        read_at: fresh.read_at ? fresh.read_at.toISOString() : now.toISOString(),
      },
      meta: { correlation_id: correlationId },
    };
  }

  async markAllRead(
    actor: { userId: string; merchantId: string | null; role: string },
    correlationId: string
  ) {
    const { userId, merchantId } = await assertRecipientSession(this.prisma, actor);
    const now = new Date();
    const res = await this.prisma.notification.updateMany({
      where: {
        merchant_id: merchantId,
        recipient_user_id: userId,
        read_at: null,
      },
      data: { read_at: now },
    });

    return {
      data: {
        updated_count: res.count,
        read_at: now.toISOString(),
      },
      meta: { correlation_id: correlationId },
    };
  }

  async listAdminRecoverableDeliveries(
    actor: { userId: string; merchantId: string | null; role: string },
    query: { state?: string; channel?: string; cursor?: string; limit?: string | number },
    correlationId: string
  ) {
    return listAdminRecoverableDeliveries(this.prisma, this.config, actor, query, correlationId);
  }

  async redeliverNotificationDelivery(
    actor: { userId: string; merchantId: string | null; role: string },
    deliveryId: string,
    body: RedeliverNotificationDeliveryRequest,
    clientIp: string,
    correlationId: string
  ) {
    return redeliverNotificationDelivery(
      this.prisma,
      actor,
      deliveryId,
      body,
      clientIp,
      correlationId
    );
  }
}
