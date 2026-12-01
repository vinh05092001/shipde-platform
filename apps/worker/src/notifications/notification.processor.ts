import { Injectable, Inject, Optional } from '@nestjs/common';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  NotificationSeverityEnum,
  NotificationStatusEnum,
  OutboxStatusEnum,
  Prisma,
  RoleEnum,
} from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  NOTIFICATION_MATRIX_RULES,
  NotificationDeliveryRetryEnvelope,
  NotificationEventType,
  NotificationOutboxEnvelope,
  SEVERITY_RANK,
  buildDeliveryRetryOutboxKey,
  buildProviderSubmissionId,
  isDeliveryRetryEnvelope,
  maskNotificationEmail,
  mustRetainUntilResolved,
  validateNotificationEnvelope,
} from '@shipde/contracts';
import {
  AppConfig,
  formatStructuredLog,
  normalizeCorrelationId,
  resolveNotificationDeliveryConfig,
} from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import {
  INotificationEmailTransport,
  NOTIFICATION_EMAIL_TRANSPORT,
  NotificationEmailTransport,
} from './notification-email.transport';

function toPrismaSeverity(s: 'critical' | 'high' | 'medium'): NotificationSeverityEnum {
  if (s === 'critical') return NotificationSeverityEnum.CRITICAL;
  if (s === 'high') return NotificationSeverityEnum.HIGH;
  return NotificationSeverityEnum.MEDIUM;
}

function matchesScope(scopes: string[] | null | undefined, requiredId: string | null): boolean {
  if (!requiredId) return true;
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  return scopes.includes('*') || scopes.includes(requiredId);
}

function buildSafeNotificationSnapshot(envelope: NotificationOutboxEnvelope): {
  title: string;
  body: string;
  linkPath: string;
} {
  const rule = NOTIFICATION_MATRIX_RULES[envelope.event];
  const src = envelope.source;
  const title = rule.label;

  // Source-specific wording preserving BR-AVL-02, BR-IDEM-02, DEC-014/015 distinctions
  switch (envelope.event) {
    case 'EVT-COM-09-01':
      return {
        title: 'Cảnh báo bảo mật / thay đổi định danh',
        body: `Phát sinh thay đổi bảo mật (${String((envelope.payload as any).change_kind)}) cho tham chiếu ${src.id}.`,
        linkPath: '/settings/notifications',
      };
    case 'EVT-COM-09-03':
      return {
        title: 'Không có tuyến vận chuyển khả dụng',
        body: `Đơn hàng ${String((envelope.payload as any).order_id)} (phiên bản ${String((envelope.payload as any).input_revision)}) hiện không có hãng vận chuyển khả dụng.`,
        linkPath: `/orders/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-04':
      return {
        title: 'API hãng vận chuyển gián đoạn / quá thời gian chờ',
        body: `Hãng vận chuyển gặp sự cố ${String((envelope.payload as any).failure_kind)} (sự cố ${String((envelope.payload as any).incident_id)}).`,
        linkPath: '/settings/carriers',
      };
    case 'EVT-COM-09-05':
      return {
        title: 'Không xác định kết quả tạo vận đơn — cần đối chiếu',
        body: `Vận đơn ${String((envelope.payload as any).shipment_id)} ở trạng thái CREATE_OUTCOME_UNKNOWN. Cần đối chiếu trạng thái hãng trước khi thao tác lại.`,
        linkPath: `/shipments/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-12':
      return {
        title: 'Chênh lệch đối soát ngân hàng',
        body: `Lô đối soát ${String((envelope.payload as any).batch_id)} chênh lệch ${String((envelope.payload as any).difference_vnd)} VND (mức bằng chứng: ${String((envelope.payload as any).evidence_level)}).`,
        linkPath: `/reconciliation/${encodeURIComponent(src.id)}`,
      };
    case 'EVT-COM-09-14':
      return {
        title: 'Khiếu nại đã được hãng chấp nhận — chưa nhận tiền ngân hàng',
        body: `Khiếu nại ${String((envelope.payload as any).claim_id)} đã được hãng chấp nhận ${String((envelope.payload as any).accepted_amount_vnd)} VND nhưng chưa có chứng từ thu tiền ngân hàng.`,
        linkPath: `/claims/${encodeURIComponent(src.id)}`,
      };
    default:
      return {
        title,
        body: `Sự kiện ${envelope.event} cho ${src.type} ${src.id}.`,
        linkPath: '/settings/notifications',
      };
  }
}

/** Email states that still need the worker or an operator, so retention must keep the notice. */
const UNFINISHED_EMAIL_STATES = [
  NotificationDeliveryStateEnum.PENDING,
  NotificationDeliveryStateEnum.IN_FLIGHT,
  NotificationDeliveryStateEnum.FAILED,
  NotificationDeliveryStateEnum.UNKNOWN,
  NotificationDeliveryStateEnum.DEAD_LETTER,
];

/** Keeps one purge delete below PostgreSQL's bind-parameter limit. */
const PURGE_IDS_PER_DELETE = 1000;

/** The only row a retry event may act on, matched by exact state, attempt and submission. */
function retryRowWhere(
  envelope: NotificationDeliveryRetryEnvelope
): Prisma.NotificationChannelDeliveryWhereInput {
  const row = { id: envelope.delivery_id, notification_id: envelope.notification_id };
  const previousAttempt = envelope.expected_attempt - 1;
  return envelope.automatic
    ? {
        ...row,
        state: NotificationDeliveryStateEnum.FAILED,
        attempts: previousAttempt,
        provider_submission_id: buildProviderSubmissionId(
          envelope.notification_id,
          previousAttempt
        ),
      }
    : {
        ...row,
        state: NotificationDeliveryStateEnum.PENDING,
        attempts: envelope.expected_attempt,
        provider_submission_id: envelope.provider_submission_id,
      };
}

/**
 * D5: moves the row of a retry that was never sent to DEAD_LETTER, where an operator can recover it.
 * It keeps the row's attempt and submission. Sent, in-flight, UNKNOWN and newer rows do not match.
 */
export async function deadLetterUnsentRetry(
  tx: Prisma.TransactionClient,
  envelope: NotificationDeliveryRetryEnvelope,
  errorCode: 'RETRY_JOB_EXHAUSTED' | 'ATTEMPT_CAP_REACHED',
  correlationId: string
): Promise<boolean> {
  const delivery = await tx.notificationChannelDelivery.findFirst({
    where: {
      id: envelope.delivery_id,
      channel: NotificationChannelEnum.EMAIL,
      notification: { id: envelope.notification_id, merchant_id: envelope.merchant_id },
    },
  });
  if (!delivery) return false;
  const moved = await tx.notificationChannelDelivery.updateMany({
    where: retryRowWhere(envelope),
    data: { state: NotificationDeliveryStateEnum.DEAD_LETTER, last_error_code: errorCode },
  });
  if (moved.count === 0) return false;
  await tx.auditLog.create({
    data: {
      merchant_id: envelope.merchant_id,
      user_id: null,
      actor: 'system',
      action: 'NOTIFICATION_EMAIL_DEAD_LETTERED',
      entity_type: 'Notification',
      entity_id: envelope.notification_id,
      new_value: {
        delivery_id: envelope.delivery_id,
        channel: 'email',
        attempts: delivery.attempts,
        provider_submission_id: delivery.provider_submission_id,
        previous_error_code: delivery.last_error_code,
        last_error_code: errorCode,
        correlation_id: correlationId,
      },
      reason: 'Email retry was not sent and cannot run; moved to DEAD_LETTER for operator recovery',
    },
  });
  return true;
}

export interface ProcessNotificationResult {
  status: 'PROCESSED' | 'RESOLVED' | 'DEAD_LETTER_INVALID_CONTRACT';
  recipientCount: number;
  resolvedCount: number;
  error?: string;
}

@Injectable()
export class NotificationProcessor {
  private readonly emailTransport: INotificationEmailTransport;

  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional()
    @Inject(NOTIFICATION_EMAIL_TRANSPORT)
    injectedTransport?: INotificationEmailTransport
  ) {
    this.emailTransport = injectedTransport || new NotificationEmailTransport(this.config);
  }

  /**
   * Processes one NOTIFICATION_EVENT envelope from the outbox/queue (D1–D6).
   * Idempotent under at-least-once delivery; invalid payloads fail closed to dead-letter.
   */
  async processEnvelope(
    rawEnvelope: unknown,
    correlationIdRaw: string,
    now: Date = new Date(),
    outboxId?: string
  ): Promise<ProcessNotificationResult> {
    const correlationId = normalizeCorrelationId(correlationIdRaw);

    // D5: Automatic retries and operator releases arrive as DELIVERY_RETRY events
    if (isDeliveryRetryEnvelope(rawEnvelope)) {
      await this.processDeliveryRetry(rawEnvelope, correlationId, now);
      return { status: 'PROCESSED', recipientCount: 1, resolvedCount: 0 };
    }

    const validation = validateNotificationEnvelope(rawEnvelope);
    if (!validation.valid || !validation.groupKey) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'worker',
          correlationId,
          message: `Invalid NOTIFICATION_EVENT payload rejected to dead-letter: ${validation.error}`,
          metadata: { error: validation.error },
        })
      );
      return {
        status: 'DEAD_LETTER_INVALID_CONTRACT',
        recipientCount: 0,
        resolvedCount: 0,
        error: validation.error,
      };
    }

    const envelope = rawEnvelope as NotificationOutboxEnvelope;
    const rule = NOTIFICATION_MATRIX_RULES[envelope.event];

    // D6: Resolution targeting — marks matching ACTIVE notices RESOLVED idempotently
    if (envelope.is_resolution === true) {
      const resolvedAt = new Date(envelope.occurred_at);
      const res = await this.prisma.notification.updateMany({
        where: {
          merchant_id: envelope.merchant_id,
          event_type: envelope.event,
          group_key: validation.groupKey,
          status: NotificationStatusEnum.ACTIVE,
        },
        data: {
          status: NotificationStatusEnum.RESOLVED,
          resolved_at: resolvedAt,
        },
      });
      return {
        status: 'RESOLVED',
        recipientCount: 0,
        resolvedCount: res.count,
      };
    }

    // D4: Expand eligible recipients once at dispatch time
    const recipients = await this.resolveEligibleRecipients(envelope);
    if (recipients.length === 0) {
      return { status: 'PROCESSED', recipientCount: 0, resolvedCount: 0 };
    }

    const deliveryCfg = resolveNotificationDeliveryConfig(this.config);
    const retentionUntil = new Date(
      now.getTime() + deliveryCfg.retentionDays * 24 * 60 * 60 * 1000
    );
    const snapshot = buildSafeNotificationSnapshot(envelope);
    const severityEnum = toPrismaSeverity(rule.severity);
    const severityRank = SEVERITY_RANK[rule.severity];

    for (const user of recipients) {
      const prefs = (user.notification_preferences as any) || {};
      const channelsPref = prefs.channels || {};
      const subsPref = prefs.subscriptions || {};
      const isProtected = Boolean(rule.protectedSubscriptionKey);

      // Non-protected events honor persisted subscription preference
      if (!isProtected && rule.subscriptionKey && subsPref[rule.subscriptionKey] === false) {
        continue;
      }

      // D3: Protected events ALWAYS deliver in-app regardless of channels.in_app=false
      const shouldDeliverInApp =
        isProtected || (rule.defaultChannels.includes('in_app') && channelsPref.in_app !== false);

      if (!shouldDeliverInApp && !rule.defaultChannels.includes('email')) {
        continue;
      }

      // D6: Preserve frozen canonical validation.groupKey (immutable across midnight/timezone replay)
      const effectiveGroupKey = validation.groupKey;

      const contributionKey =
        outboxId || `${envelope.event}:${envelope.source.id}:${envelope.occurred_at}`;

      // D6 P1 #4: one transaction for digest group insert-if-absent + contribution dedupe + count increment.
      // createMany(skipDuplicates) is INSERT ... ON CONFLICT DO NOTHING: a concurrent first contribution
      // waits for the winning insert instead of failing with P2002 (Prisma upsert can race to a plain INSERT).
      const groupWhere = {
        merchant_id_event_type_group_key_recipient_user_id: {
          merchant_id: envelope.merchant_id,
          event_type: envelope.event,
          group_key: effectiveGroupKey,
          recipient_user_id: user.id,
        },
      };
      const notification = rule.digest
        ? await this.prisma.$transaction(async (tx) => {
            await tx.notification.createMany({
              skipDuplicates: true,
              data: [
                {
                  merchant_id: envelope.merchant_id,
                  recipient_user_id: user.id,
                  event_type: envelope.event,
                  severity: severityEnum,
                  severity_rank: severityRank,
                  title: snapshot.title,
                  body: snapshot.body,
                  source_type: envelope.source.type,
                  source_id: envelope.source.id,
                  source_branch_id: envelope.source.branch_id,
                  source_warehouse_id: envelope.source.warehouse_id,
                  source_carrier_account_id: envelope.source.carrier_account_id,
                  group_key: effectiveGroupKey,
                  digest_count: 0,
                  link_path: snapshot.linkPath,
                  status: NotificationStatusEnum.ACTIVE,
                  retention_until: retentionUntil,
                  retain_until_resolved: mustRetainUntilResolved(envelope),
                },
              ],
            });
            const base = await tx.notification.findUniqueOrThrow({ where: groupWhere });
            const inserted = await tx.notificationDigestContribution.createMany({
              data: [{ notification_id: base.id, contribution_key: contributionKey }],
              skipDuplicates: true,
            });
            if (inserted.count > 0) {
              return tx.notification.update({
                where: { id: base.id },
                data: {
                  digest_count: { increment: inserted.count },
                  body: snapshot.body,
                },
              });
            }
            return base;
          })
        : await this.prisma.notification.upsert({
            where: {
              merchant_id_event_type_group_key_recipient_user_id: {
                merchant_id: envelope.merchant_id,
                event_type: envelope.event,
                group_key: effectiveGroupKey,
                recipient_user_id: user.id,
              },
            },
            create: {
              merchant_id: envelope.merchant_id,
              recipient_user_id: user.id,
              event_type: envelope.event,
              severity: severityEnum,
              severity_rank: severityRank,
              title: snapshot.title,
              body: snapshot.body,
              source_type: envelope.source.type,
              source_id: envelope.source.id,
              source_branch_id: envelope.source.branch_id,
              source_warehouse_id: envelope.source.warehouse_id,
              source_carrier_account_id: envelope.source.carrier_account_id,
              group_key: effectiveGroupKey,
              digest_count: 1,
              link_path: snapshot.linkPath,
              status: NotificationStatusEnum.ACTIVE,
              retention_until: retentionUntil,
              retain_until_resolved: mustRetainUntilResolved(envelope),
            },
            update: {},
          });

      // 1. In-app channel delivery row
      if (shouldDeliverInApp) {
        // Insert-if-absent (ON CONFLICT DO NOTHING): concurrent contributions to one digest group share
        // this row; an existing row is left unchanged, as the previous upsert with update: {} did.
        await this.prisma.notificationChannelDelivery.createMany({
          skipDuplicates: true,
          data: [
            {
              notification_id: notification.id,
              channel: NotificationChannelEnum.IN_APP,
              state: NotificationDeliveryStateEnum.SENT,
              attempts: 1,
              sent_at: now,
              correlation_id: correlationId,
            },
          ],
        });

        if (isProtected) {
          await this.recordAudit(envelope.merchant_id, {
            action: 'NOTIFICATION_PROTECTED_DISPATCHED',
            entityId: notification.id,
            newValue: {
              event_type: envelope.event,
              channel: 'in_app',
              outcome: 'SENT',
              recipient_user_id: user.id,
              correlation_id: correlationId,
            },
            reason: 'Protected notification in-app dispatch',
          });
        }
      }

      // 2. Email channel delivery (when required by matrix or enabled for email-capable events)
      const shouldAttemptEmail =
        rule.defaultChannels.includes('email') && (isProtected || channelsPref.email !== false);

      if (shouldAttemptEmail) {
        await this.dispatchEmailForNotification({
          merchantId: envelope.merchant_id,
          notificationId: notification.id,
          eventType: envelope.event,
          isProtected,
          recipientUserId: user.id,
          recipientEmail: user.email,
          recipientEmailVerifiedAt: user.email_verified_at,
          subject: snapshot.title,
          body: snapshot.body,
          correlationId,
          now,
        });
      }
    }

    return {
      status: 'PROCESSED',
      recipientCount: recipients.length,
      resolvedCount: 0,
    };
  }

  private async resolveEligibleRecipients(envelope: NotificationOutboxEnvelope) {
    const rule = NOTIFICATION_MATRIX_RULES[envelope.event];
    const users = await this.prisma.user.findMany({
      where: {
        merchant_id: envelope.merchant_id,
        role: { not: RoleEnum.PLATFORM_ADMIN },
      },
      select: {
        id: true,
        role: true,
        status: true,
        email: true,
        email_verified_at: true,
        custom_role_id: true,
        store_scopes: true,
        warehouse_scopes: true,
        carrier_account_scopes: true,
        notification_preferences: true,
        timezone: true,
      },
    });

    // Load custom role permissions for users that have a custom_role_id
    const customRoleIds = Array.from(
      new Set(users.map((u) => u.custom_role_id).filter((id): id is string => Boolean(id)))
    );
    const rolePermMap = new Map<string, Set<string>>();
    if (customRoleIds.length > 0 && rule.customRolePermission) {
      const perms = await this.prisma.rolePermission.findMany({
        where: {
          role_id: { in: customRoleIds },
          permission: { code: rule.customRolePermission },
        },
        select: { role_id: true, permission: { select: { code: true } } },
      });
      for (const p of perms) {
        const set = rolePermMap.get(p.role_id) || new Set<string>();
        set.add(p.permission.code);
        rolePermMap.set(p.role_id, set);
      }
    }

    const affectedUserId =
      envelope.event === 'EVT-COM-09-01'
        ? String((envelope.payload as any).affected_user_id || '')
        : null;

    return users.filter((u) => {
      if (u.role === RoleEnum.PLATFORM_ADMIN) return false;
      const statusLower = String(u.status || '').toLowerCase();
      if (statusLower === 'disabled' || statusLower === 'suspended') return false;

      // EVT-COM-09-01: affected user is always addressed regardless of role
      if (rule.includeAffectedUser && affectedUserId && u.id === affectedUserId) {
        return true;
      }

      const roleMatched =
        rule.eligibleBaseRoles.includes(u.role as any) ||
        Boolean(
          rule.customRolePermission &&
          u.custom_role_id &&
          rolePermMap.get(u.custom_role_id)?.has(rule.customRolePermission)
        );
      if (!roleMatched) return false;

      // Check every required scope dimension (D4)
      for (const dim of rule.scopeDimensions) {
        if (dim === 'branch_id' && !matchesScope(u.store_scopes, envelope.source.branch_id)) {
          return false;
        }
        if (
          dim === 'warehouse_id' &&
          !matchesScope(u.warehouse_scopes, envelope.source.warehouse_id)
        ) {
          return false;
        }
        if (
          dim === 'carrier_account_id' &&
          !matchesScope(u.carrier_account_scopes, envelope.source.carrier_account_id)
        ) {
          return false;
        }
      }

      return true;
    });
  }

  /**
   * D3/D5 email delivery state machine:
   * - Missing/unverified email -> SKIPPED_NO_VERIFIED_EMAIL
   * - Stores provider_submission_id BEFORE provider call
   * - Timeout or missing message id -> UNKNOWN (NEVER auto-retried)
   * - Only FAILED retries automatically, after the configured backoff, up to maxAttempts -> DEAD_LETTER
   */
  async dispatchEmailForNotification(params: {
    merchantId: string;
    notificationId: string;
    eventType: NotificationEventType;
    isProtected: boolean;
    recipientUserId: string;
    recipientEmail: string | null;
    recipientEmailVerifiedAt: Date | null;
    subject: string;
    body: string;
    correlationId: string;
    now: Date;
  }): Promise<NotificationDeliveryStateEnum> {
    const deliveryCfg = resolveNotificationDeliveryConfig(this.config);

    // Check existing row to prevent duplicate send on replay or UNKNOWN rows
    let delivery = await this.prisma.notificationChannelDelivery.findUnique({
      where: {
        notification_id_channel: {
          notification_id: params.notificationId,
          channel: NotificationChannelEnum.EMAIL,
        },
      },
    });

    if (
      delivery &&
      (delivery.state === NotificationDeliveryStateEnum.SENT ||
        delivery.state === NotificationDeliveryStateEnum.UNKNOWN ||
        delivery.state === NotificationDeliveryStateEnum.FAILED ||
        delivery.state === NotificationDeliveryStateEnum.DEAD_LETTER ||
        delivery.state === NotificationDeliveryStateEnum.IN_FLIGHT)
    ) {
      return delivery.state;
    }

    // D3: Missing or unverified email -> truthful SKIPPED_NO_VERIFIED_EMAIL
    if (!params.recipientEmail || !params.recipientEmailVerifiedAt) {
      const skipped = await this.prisma.notificationChannelDelivery.upsert({
        where: {
          notification_id_channel: {
            notification_id: params.notificationId,
            channel: NotificationChannelEnum.EMAIL,
          },
        },
        create: {
          notification_id: params.notificationId,
          channel: NotificationChannelEnum.EMAIL,
          state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
          attempts: 0,
          last_error_code: 'NO_VERIFIED_EMAIL',
          correlation_id: params.correlationId,
        },
        update: {
          state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
          last_error_code: 'NO_VERIFIED_EMAIL',
          correlation_id: params.correlationId,
        },
      });
      if (params.isProtected) {
        await this.recordAudit(params.merchantId, {
          action: 'NOTIFICATION_PROTECTED_DISPATCHED',
          entityId: params.notificationId,
          newValue: {
            event_type: params.eventType,
            channel: 'email',
            outcome: skipped.state,
            recipient_email_masked: maskNotificationEmail(params.recipientEmail),
            correlation_id: params.correlationId,
          },
          reason: 'Protected email skipped: no verified email',
        });
      }
      return skipped.state;
    }

    // Ensure row exists in PENDING (handle concurrent P2002 safely)
    if (!delivery) {
      try {
        delivery = await this.prisma.notificationChannelDelivery.create({
          data: {
            notification_id: params.notificationId,
            channel: NotificationChannelEnum.EMAIL,
            state: NotificationDeliveryStateEnum.PENDING,
            attempts: 0,
            correlation_id: params.correlationId,
          },
        });
      } catch (err: any) {
        if (err?.code !== 'P2002') throw err;
        delivery = await this.prisma.notificationChannelDelivery.findUniqueOrThrow({
          where: {
            notification_id_channel: {
              notification_id: params.notificationId,
              channel: NotificationChannelEnum.EMAIL,
            },
          },
        });
      }
    }

    // Only the first attempt runs here. DELIVERY_RETRY outbox events own every later one (D5 backoff).
    const submissionId = buildProviderSubmissionId(params.notificationId, 1);
    // D5 P1 #2: Atomic CAS claim BEFORE calling provider (prevents concurrent double-send)
    const claimed = await this.prisma.notificationChannelDelivery.updateMany({
      where: { id: delivery.id, state: NotificationDeliveryStateEnum.PENDING, attempts: 0 },
      data: {
        state: NotificationDeliveryStateEnum.IN_FLIGHT,
        attempts: 1,
        provider_submission_id: submissionId,
        correlation_id: params.correlationId,
      },
    });
    if (claimed.count === 0) {
      // Already claimed, finalized, or waiting for its retry event; re-read without sending
      const latest = await this.prisma.notificationChannelDelivery.findUnique({
        where: { id: delivery.id },
      });
      return latest?.state ?? delivery.state;
    }

    const outcome = await this.executeClaimedEmailAttempt({
      deliveryId: delivery.id,
      merchantId: params.merchantId,
      notificationId: params.notificationId,
      attemptCount: 1,
      submissionId,
      recipientEmail: params.recipientEmail,
      subject: params.subject,
      body: params.body,
      correlationId: params.correlationId,
      now: params.now,
      exhaustedOnFail: deliveryCfg.emailMaxAttempts <= 1,
    });
    if (outcome === null) {
      const latest = await this.prisma.notificationChannelDelivery.findUnique({
        where: { id: delivery.id },
      });
      return latest?.state ?? NotificationDeliveryStateEnum.UNKNOWN;
    }

    if (params.isProtected) {
      await this.recordAudit(params.merchantId, {
        action: 'NOTIFICATION_PROTECTED_DISPATCHED',
        entityId: params.notificationId,
        newValue: {
          event_type: params.eventType,
          channel: 'email',
          outcome,
          recipient_email_masked: maskNotificationEmail(params.recipientEmail),
          correlation_id: params.correlationId,
        },
        reason: 'Protected email delivery outcome recorded',
      });
    }

    return outcome;
  }

  /**
   * D5: Executes one DELIVERY_RETRY outbox job with at most ONE provider call. It is either:
   * - an operator RELEASE_FOR_RETRY of a reserved PENDING row (works even at the attempt cap), or
   * - the automatic retry of a FAILED row, which the dispatcher holds until its backoff has passed.
   * Returns null when there is no such row, or when the provider's result was not saved.
   */
  async processDeliveryRetry(
    envelope: NotificationDeliveryRetryEnvelope,
    correlationId: string,
    now: Date = new Date()
  ): Promise<NotificationDeliveryStateEnum | null> {
    const delivery = await this.prisma.notificationChannelDelivery.findFirst({
      where: {
        id: envelope.delivery_id,
        notification_id: envelope.notification_id,
        channel: NotificationChannelEnum.EMAIL,
        notification: { merchant_id: envelope.merchant_id },
      },
      include: {
        notification: {
          include: {
            recipient: { select: { email: true, email_verified_at: true } },
          },
        },
      },
    });
    if (!delivery) return null;

    const claimWhere = retryRowWhere(envelope);
    const maxAttempts = resolveNotificationDeliveryConfig(this.config).emailMaxAttempts;
    // The cap may have been lowered while this retry waited.
    if (envelope.automatic && envelope.expected_attempt > maxAttempts) {
      const moved = await this.prisma.$transaction((tx) =>
        deadLetterUnsentRetry(tx, envelope, 'ATTEMPT_CAP_REACHED', correlationId)
      );
      return moved ? NotificationDeliveryStateEnum.DEAD_LETTER : delivery.state;
    }

    const recipientEmail = delivery.notification.recipient?.email;
    const verifiedAt = delivery.notification.recipient?.email_verified_at;
    if (!recipientEmail || !verifiedAt) {
      await this.prisma.notificationChannelDelivery.updateMany({
        where: claimWhere,
        data: {
          state: NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL,
          last_error_code: 'NO_VERIFIED_EMAIL',
          correlation_id: correlationId,
        },
      });
      return NotificationDeliveryStateEnum.SKIPPED_NO_VERIFIED_EMAIL;
    }

    // Atomic CAS claim: only the exact reserved or previous attempt matches
    const claimed = await this.prisma.notificationChannelDelivery.updateMany({
      where: claimWhere,
      data: {
        state: NotificationDeliveryStateEnum.IN_FLIGHT,
        attempts: envelope.expected_attempt,
        provider_submission_id: envelope.provider_submission_id,
        correlation_id: correlationId,
      },
    });
    if (claimed.count === 0) {
      // Already claimed, finalized, or superseded -> do NOT send again
      return delivery.state;
    }

    const outcome = await this.executeClaimedEmailAttempt({
      deliveryId: delivery.id,
      merchantId: envelope.merchant_id,
      notificationId: delivery.notification_id,
      attemptCount: envelope.expected_attempt,
      submissionId: envelope.provider_submission_id,
      recipientEmail,
      subject: delivery.notification.title,
      body: delivery.notification.body,
      correlationId,
      now,
      // An operator release runs exactly 1 attempt: failure -> DEAD_LETTER
      exhaustedOnFail: !envelope.automatic || envelope.expected_attempt >= maxAttempts,
    });
    if (outcome === null) return null;
    const eventType = delivery.notification.event_type as NotificationEventType;
    if (NOTIFICATION_MATRIX_RULES[eventType]?.protectedSubscriptionKey) {
      await this.recordAudit(envelope.merchant_id, {
        action: 'NOTIFICATION_PROTECTED_DISPATCHED',
        entityId: delivery.notification_id,
        newValue: {
          event_type: eventType,
          channel: 'email',
          outcome,
          recipient_email_masked: maskNotificationEmail(recipientEmail),
          correlation_id: correlationId,
        },
        reason: 'Protected email retry outcome recorded',
      });
    }
    return outcome;
  }

  private async executeClaimedEmailAttempt(params: {
    deliveryId: string;
    merchantId: string;
    notificationId: string;
    attemptCount: number;
    submissionId: string;
    recipientEmail: string;
    subject: string;
    body: string;
    correlationId: string;
    now: Date;
    exhaustedOnFail: boolean;
  }): Promise<NotificationDeliveryStateEnum | null> {
    let res: {
      outcome: 'SENT' | 'FAILED' | 'UNKNOWN' | 'NOT_CONFIGURED';
      providerMessageId?: string | null;
      errorCode?: string | null;
    };

    try {
      res = await this.emailTransport.send({
        to: params.recipientEmail,
        subject: params.subject,
        body: params.body,
        submissionId: params.submissionId,
        correlationId: params.correlationId,
      });
    } catch {
      // D5 P1 #2: Transport exception after potential send MUST resolve to UNKNOWN (never stuck IN_FLIGHT)
      res = {
        outcome: 'UNKNOWN',
        providerMessageId: null,
        errorCode: 'TRANSPORT_EXCEPTION_UNKNOWN',
      };
    }

    const finalizeWhere = {
      id: params.deliveryId,
      state: NotificationDeliveryStateEnum.IN_FLIGHT,
      attempts: params.attemptCount,
      provider_submission_id: params.submissionId,
    };

    let next: {
      state: NotificationDeliveryStateEnum;
      last_error_code: string | null;
      provider_message_id?: string;
      sent_at?: Date;
    };
    if (res.outcome === 'NOT_CONFIGURED') {
      next = {
        state: NotificationDeliveryStateEnum.NOT_CONFIGURED,
        last_error_code: res.errorCode || 'EMAIL_PROVIDER_NOT_CONFIGURED',
      };
    } else if (res.outcome === 'SENT' && res.providerMessageId) {
      next = {
        state: NotificationDeliveryStateEnum.SENT,
        last_error_code: null,
        provider_message_id: res.providerMessageId,
        sent_at: params.now,
      };
    } else if (res.outcome === 'FAILED') {
      next = {
        state: params.exhaustedOnFail
          ? NotificationDeliveryStateEnum.DEAD_LETTER
          : NotificationDeliveryStateEnum.FAILED,
        last_error_code: res.errorCode || 'EMAIL_DELIVERY_FAILED',
      };
    } else {
      next = {
        state: NotificationDeliveryStateEnum.UNKNOWN,
        last_error_code: res.errorCode || 'MISSING_PROVIDER_MESSAGE_ID',
      };
    }

    // One transaction: the state, its audit entry and (for FAILED) the stored next attempt.
    return this.prisma.$transaction(async (tx) => {
      const finalized = await tx.notificationChannelDelivery.updateMany({
        where: finalizeWhere,
        data: next,
      });
      if (finalized.count === 0) {
        // Recovery or an operator already took over this attempt: record what the provider said,
        // but never as a saved outcome.
        await this.recordAudit(
          params.merchantId,
          {
            action: 'NOTIFICATION_EMAIL_LATE_RESULT_NOT_SAVED',
            entityId: params.notificationId,
            newValue: {
              committed: false,
              delivery_id: params.deliveryId,
              channel: 'email',
              attempt: params.attemptCount,
              provider_submission_id: params.submissionId,
              observed_outcome: res.outcome,
              observed_provider_message_id: res.providerMessageId ?? null,
              correlation_id: params.correlationId,
            },
            reason:
              'Provider result arrived after this attempt was superseded; nothing was changed',
          },
          tx
        );
        return null;
      }

      if (next.state === NotificationDeliveryStateEnum.DEAD_LETTER) {
        await this.recordAudit(
          params.merchantId,
          {
            action: 'NOTIFICATION_EMAIL_DEAD_LETTERED',
            entityId: params.notificationId,
            newValue: {
              delivery_id: params.deliveryId,
              channel: 'email',
              attempts: params.attemptCount,
              last_error_code: next.last_error_code,
              recipient_email_masked: maskNotificationEmail(params.recipientEmail),
              correlation_id: params.correlationId,
            },
            reason: 'Email delivery exhausted configured attempts and moved to DEAD_LETTER',
          },
          tx
        );
      }

      if (next.state === NotificationDeliveryStateEnum.FAILED) {
        const nextAttempt = params.attemptCount + 1;
        const steps = resolveNotificationDeliveryConfig(this.config).emailBackoffMs;
        const failedAt = new Date();
        await tx.outboxEvent.create({
          data: {
            event_type: NOTIFICATION_EVENT,
            payload: {
              schema_version: 1,
              kind: 'DELIVERY_RETRY',
              automatic: true,
              merchant_id: params.merchantId,
              notification_id: params.notificationId,
              delivery_id: params.deliveryId,
              expected_attempt: nextAttempt,
              provider_submission_id: buildProviderSubmissionId(params.notificationId, nextAttempt),
              occurred_at: failedAt.toISOString(),
            },
            correlation_id: params.correlationId,
            idempotency_key: buildDeliveryRetryOutboxKey({
              merchantId: params.merchantId,
              deliveryId: params.deliveryId,
              attempt: nextAttempt,
              automatic: true,
            }),
            status: OutboxStatusEnum.PENDING,
            // The last configured step repeats.
            scheduled_at: new Date(
              failedAt.getTime() + steps[Math.min(params.attemptCount, steps.length) - 1]
            ),
          },
        });
      }
      return next.state;
    });
  }

  /**
   * D5 P1 #2: Recovers stranded IN_FLIGHT email attempts after worker crash to UNKNOWN
   * without re-sending, surfacing them in GET /api/v1/admin/notification-deliveries.
   */
  async recoverStaleInFlightDeliveries(
    olderThanMs = 60000,
    now: Date = new Date()
  ): Promise<{ recoveredCount: number }> {
    const cutoff = new Date(now.getTime() - olderThanMs);
    const res = await this.prisma.notificationChannelDelivery.updateMany({
      where: {
        channel: NotificationChannelEnum.EMAIL,
        state: NotificationDeliveryStateEnum.IN_FLIGHT,
        updated_at: { lte: cutoff },
      },
      data: {
        state: NotificationDeliveryStateEnum.UNKNOWN,
        last_error_code: 'WORKER_CRASH_AMBIGUOUS',
      },
    });
    return { recoveredCount: res.count };
  }

  /**
   * D6 Retention cleanup: batched per single tenant (strict tenant isolation),
   * deletes expired notifications + channel deliveries while preserving immutable AuditLog.
   * Notices stored with retain_until_resolved must also be RESOLVED, and an unfinished email keeps
   * any notice. Nothing calls this automatically.
   */
  async purgeExpiredForTenant(
    merchantId: string,
    asOf: Date,
    correlationId: string
  ): Promise<{ deletedCount: number }> {
    // One transaction: rows are never deleted without their audit entry.
    return this.prisma.$transaction(async (tx) => {
      // Lock first, then check: adding a delivery locks its notice through the foreign key, so each
      // delete below sees any email row that was being added. Delete only the locked ids: a notice
      // committed after this statement isn't locked and waits for a later purge.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT "id" FROM "notifications"
        WHERE "merchant_id" = ${merchantId}::uuid AND "retention_until" <= ${asOf}
        ORDER BY "id" FOR UPDATE`;
      let deletedCount = 0;
      for (let i = 0; i < locked.length; i += PURGE_IDS_PER_DELETE) {
        const res = await tx.notification.deleteMany({
          where: {
            id: { in: locked.slice(i, i + PURGE_IDS_PER_DELETE).map((row) => row.id) },
            merchant_id: merchantId,
            retention_until: { lte: asOf },
            OR: [{ retain_until_resolved: false }, { status: NotificationStatusEnum.RESOLVED }],
            deliveries: {
              none: {
                channel: NotificationChannelEnum.EMAIL,
                state: { in: UNFINISHED_EMAIL_STATES },
              },
            },
          },
        });
        deletedCount += res.count;
      }
      if (deletedCount > 0) {
        await this.recordAudit(
          merchantId,
          {
            action: 'NOTIFICATION_RETENTION_PURGED',
            entityId: merchantId,
            newValue: {
              deleted_count: deletedCount,
              as_of: asOf.toISOString(),
              correlation_id: normalizeCorrelationId(correlationId),
            },
            reason: 'Tenant-scoped notification retention cleanup',
          },
          tx
        );
      }
      return { deletedCount };
    });
  }

  private async recordAudit(
    merchantId: string,
    entry: {
      action: string;
      entityId: string;
      newValue: Record<string, unknown>;
      reason: string;
    },
    db: Prisma.TransactionClient = this.prisma
  ): Promise<void> {
    await db.auditLog.create({
      data: {
        merchant_id: merchantId,
        user_id: null,
        actor: 'system',
        action: entry.action,
        entity_type: 'Notification',
        entity_id: entry.entityId,
        new_value: entry.newValue as any,
        reason: entry.reason,
      },
    });
  }
}
