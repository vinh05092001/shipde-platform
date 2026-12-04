import { randomUUID } from 'node:crypto';
import { OutboxStatusEnum, type Prisma } from '@prisma/client';
import {
  NOTIFICATION_EVENT,
  NotificationEventType,
  buildNotificationOutboxKey,
  buildNotificationResolutionOutboxKey,
  validateNotificationEnvelope,
  type NotificationOutboxEnvelope,
} from '@shipde/contracts';

const EVENT = NotificationEventType.EVT_COM_09_02;
/** D13: a passed declared expiry; `invalid` stays reserved for failed authentication. */
const CONDITION = 'expiring';

export interface ExpiryIncident {
  merchant_id: string;
  account_id: string;
  version_id: string;
  incident_id: string;
  expires_at: Date;
}

/** FEAT-COM-09 D6 group key: a new incident id is a new notice, never suppressed by an old one. */
export function expiryGroupKey(account_id: string, incident_id: string) {
  return `${account_id}:${CONDITION}:${incident_id}`;
}

/** The opening row's transport key; the resolution waits until this row left the queue (D14). */
export function expiryOpeningKey(merchant_id: string, account_id: string, incident_id: string) {
  return buildNotificationOutboxKey({
    merchantId: merchant_id,
    eventType: EVENT,
    sourceFingerprint: expiryGroupKey(account_id, incident_id),
  });
}

/** Builds the validated EVT-COM-09-02 envelope and its outbox key; ids and times only. */
export function expiryEnvelope(incident: ExpiryIncident, at: Date, resolve: boolean) {
  const { merchant_id, account_id, incident_id } = incident;
  const group = expiryGroupKey(account_id, incident_id);
  const envelope: NotificationOutboxEnvelope = {
    schema_version: 1,
    event: EVENT,
    occurred_at: at.toISOString(),
    merchant_id,
    is_resolution: resolve,
    ...(resolve ? { target_group_key: group, resolution_id: incident_id } : {}),
    source: {
      type: 'carrier_credential_version',
      id: incident.version_id,
      branch_id: null,
      warehouse_id: null,
      carrier_account_id: account_id,
    },
    payload: {
      carrier_account_id: account_id,
      incident_id,
      condition: CONDITION,
      expires_at: incident.expires_at.toISOString(),
    },
  };
  const check = validateNotificationEnvelope(envelope);
  if (!check.valid || check.groupKey !== group) throw new Error('Invalid EVT-COM-09-02 envelope');
  const key = resolve
    ? buildNotificationResolutionOutboxKey({
        merchantId: merchant_id,
        eventType: EVENT,
        targetGroupKey: group,
        resolutionId: incident_id,
      })
    : expiryOpeningKey(merchant_id, account_id, incident_id);
  return { envelope, key };
}

/** Writes the outbox row in the caller's transaction, with the domain change it announces. */
export async function emitExpiry(
  tx: Prisma.TransactionClient,
  incident: ExpiryIncident,
  at: Date,
  resolve: boolean
) {
  const { envelope, key } = expiryEnvelope(incident, at, resolve);
  await tx.outboxEvent.create({
    data: {
      event_type: NOTIFICATION_EVENT,
      payload: envelope as unknown as Prisma.InputJsonValue,
      correlation_id: randomUUID(),
      idempotency_key: key,
      status: OutboxStatusEnum.PENDING,
    },
  });
}
