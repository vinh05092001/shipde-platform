import { Injectable, Inject, Optional } from '@nestjs/common';
import {
  NotificationChannelEnum,
  NotificationDeliveryStateEnum,
  NotificationSeverityEnum,
  NotificationStatusEnum,
} from '@prisma/client';
import {
  NOTIFICATION_MATRIX_RULES,
  NotificationOutboxEnvelope,
  SEVERITY_RANK,
  isDeliveryRetryEnvelope,
  mustRetainUntilResolved,
  validateNotificationEnvelope,
} from '@shipde/contracts';
import {
  type AppConfig,
  formatStructuredLog,
  normalizeCorrelationId,
  resolveNotificationDeliveryConfig,
} from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { APP_CONFIG } from '../config.token';
import {
  type INotificationEmailTransport,
  NOTIFICATION_EMAIL_TRANSPORT,
  NotificationEmailTransport,
} from './notification-email.transport';
import { EmailContext } from './notification-email.attempt';
import { dispatchEmailForNotification, processDeliveryRetry } from './notification-email.delivery';
import { recordAudit } from './notification.audit';
import { resolveEligibleRecipients } from './notification.recipients';
import { purgeExpiredForTenant } from './notification.retention';
import { buildSafeNotificationSnapshot } from './notification.snapshot';

function toPrismaSeverity(s: 'critical' | 'high' | 'medium'): NotificationSeverityEnum {
  if (s === 'critical') return NotificationSeverityEnum.CRITICAL;
  if (s === 'high') return NotificationSeverityEnum.HIGH;
  return NotificationSeverityEnum.MEDIUM;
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
      await processDeliveryRetry(this.emailContext(), rawEnvelope, correlationId, now);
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
    const recipients = await resolveEligibleRecipients(this.prisma, envelope);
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
          await recordAudit(this.prisma, envelope.merchant_id, {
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
        await dispatchEmailForNotification(this.emailContext(), {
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

  /** D6 retention cleanup; see notification.retention.ts. Nothing calls this automatically. */
  async purgeExpiredForTenant(
    merchantId: string,
    asOf: Date,
    correlationId: string
  ): Promise<{ deletedCount: number }> {
    return purgeExpiredForTenant(this.prisma, merchantId, asOf, correlationId);
  }

  private emailContext(): EmailContext {
    return { prisma: this.prisma, config: this.config, transport: this.emailTransport };
  }
}
