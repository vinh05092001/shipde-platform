import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierVault } from '../carrier-accounts/carrier-vault';
import { PrismaService } from '../prisma/prisma.service';
import { readGhtkCallback, verifyGhtkQueryHash } from './ghtk-webhook-auth';
import { readGhnCallback, verifyGhnAuthorization } from './ghn-webhook-auth';
import { signatureRejected, verifyDelivery } from './webhook-signature';

type Headers = Record<string, string | string[] | undefined>;
export interface WebhookReceipt {
  event_id: string;
  status: 'ACCEPTED' | 'DUPLICATE';
  received_at: string;
}
type Stored = { id: string; body_sha256: string; received_at: Date };

const UTF8 = new TextDecoder('utf-8', { fatal: true });
/** A carrier account in this state no longer feeds Ship Dễ (ST-CARRIER-ACCOUNT). */
const CLOSED_STATUSES = new Set(['REVOKED']);
const SELECT = { id: true, body_sha256: true, received_at: true } as const;

const NOT_OBJECT = 'Nội dung webhook phải là một đối tượng JSON';

function invalidBody(): CanonicalApiException {
  return new CanonicalApiException(400, 'VALIDATION_ERROR', NOT_OBJECT, false, undefined, [
    { field: 'body', code: 'INVALID_JSON', message: NOT_OBJECT },
  ]);
}

/** Strict reading after verification: invalid UTF-8 or anything but a JSON object is a 400. */
export function assertJsonObject(raw: Buffer): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(UTF8.decode(raw));
  } catch {
    throw invalidBody();
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw invalidBody();
  return parsed as Record<string, unknown>;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === 'object' && err !== null && (err as { code?: unknown }).code === 'P2002';
}

export interface WebhookSecretPolicy {
  webhook_secret_version?: number;
  webhook_secret_previous_version?: number | null;
  webhook_secret_previous_expires_at?: Date | null;
}

/**
 * FEAT-TRK-01 A2b (D9): accepts the current key version, or the single previous version strictly
 * before its server-clock overlap expiry. Initial v1 rows default to current version 1.
 */
export function isKeyVersionAccepted(
  account: WebhookSecretPolicy,
  keyVersion: number,
  nowMs: number
): boolean {
  const currentVersion = account.webhook_secret_version ?? 1;
  if (keyVersion === currentVersion) return true;
  if (
    account.webhook_secret_previous_version !== undefined &&
    account.webhook_secret_previous_version !== null &&
    keyVersion === account.webhook_secret_previous_version &&
    account.webhook_secret_previous_expires_at instanceof Date &&
    nowMs < account.webhook_secret_previous_expires_at.getTime()
  ) {
    return true;
  }
  return false;
}

/**
 * FEAT-TRK-01 Slices A1/A2b: verify, preserve and dedupe one carrier webhook delivery. Nothing is
 * read from the database until the signature verifies; the tenant comes from the account row, never
 * from the request.
 */
@Injectable()
export class CarrierWebhooksService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(CarrierVault) private readonly vault: CarrierVault
  ) {}

  async ingest(accountId: string, headers: Headers, raw: Buffer, nowMs = Date.now()) {
    const delivery = verifyDelivery(
      (id, version) => this.vault.webhookSecret(id, version),
      accountId,
      headers,
      raw,
      nowMs
    );
    assertJsonObject(raw);
    const account = await this.prisma.carrierAccount.findUnique({
      where: { id: delivery.accountId },
      select: {
        id: true,
        merchant_id: true,
        status: true,
        webhook_secret_version: true,
        webhook_secret_previous_version: true,
        webhook_secret_previous_expires_at: true,
      },
    });
    // A deleted, revoked, or version-disallowed account answers like a bad signature.
    if (
      !account ||
      CLOSED_STATUSES.has(account.status.toUpperCase()) ||
      !isKeyVersionAccepted(account, delivery.keyVersion, nowMs)
    ) {
      throw signatureRejected();
    }
    return this.store(account, raw, delivery);
  }

  async ingestGhn(accountId: string, authorization: unknown, raw: Buffer, nowMs = Date.now()) {
    const verified = verifyGhnAuthorization(
      (id, version) => this.vault.webhookSecret(id, version),
      accountId,
      authorization
    );
    const account = await this.prisma.carrierAccount.findFirst({
      where: { id: verified.accountId, carrier_code: 'GHN', status: 'ACTIVE' },
      select: {
        id: true,
        merchant_id: true,
        external_account_ref: true,
        webhook_secret_version: true,
        webhook_secret_previous_version: true,
        webhook_secret_previous_expires_at: true,
      },
    });
    if (!account || !isKeyVersionAccepted(account, verified.version, nowMs))
      throw signatureRejected();
    const callback = readGhnCallback(assertJsonObject(raw), nowMs);
    if (String(callback.shopId) !== account.external_account_ref) throw signatureRejected();
    // Custom headers must not be echoed into the inbox. GHN carries no auth data in its body.
    if (raw.includes(verified.token)) throw invalidBody();
    return this.store(account, raw, {
      eventId: callback.eventId,
      signedAt: null,
      timestampText: null,
      senderSignature: null,
    });
  }

  async ingestGhtk(
    accountId: string,
    hash: unknown,
    raw: Buffer,
    media: 'json' | 'form',
    nowMs = Date.now()
  ) {
    const verified = verifyGhtkQueryHash(
      (id, version) => this.vault.webhookSecret(id, version),
      accountId,
      hash
    );
    const account = await this.prisma.carrierAccount.findFirst({
      where: { id: verified.accountId, carrier_code: 'GHTK', status: 'ACTIVE' },
      select: {
        id: true,
        merchant_id: true,
        webhook_secret_version: true,
        webhook_secret_previous_version: true,
        webhook_secret_previous_expires_at: true,
      },
    });
    if (!account || !isKeyVersionAccepted(account, verified.version, nowMs))
      throw signatureRejected();
    const eventId = readGhtkCallback(raw, media, verified.token, nowMs);
    return this.store(account, raw, {
      eventId,
      signedAt: null,
      timestampText: null,
      senderSignature: null,
    });
  }

  private async store(
    account: { id: string; merchant_id: string },
    raw: Buffer,
    delivery: {
      eventId: string | null;
      signedAt: Date | null;
      timestampText: string | null;
      senderSignature: string | null;
    }
  ): Promise<WebhookReceipt> {
    const body_sha256 = createHash('sha256').update(raw).digest('hex');
    const dedupe_key = delivery.eventId ? `event:${delivery.eventId}` : `sha256:${body_sha256}`;
    const where = {
      carrier_account_id_dedupe_key: { carrier_account_id: account.id, dedupe_key },
    };
    const find = () => this.prisma.carrierWebhookEvent.findUnique({ where, select: SELECT });
    const prior = await find();
    if (prior) return this.duplicate(prior, body_sha256);
    // A delivery that loses the unique key to a concurrent one re-reads the winner. If the winner
    // vanished (account deleted in between) it inserts once more; it never reports a conflict
    // without a stored event to compare with (D5).
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const row = await this.prisma.carrierWebhookEvent.create({
          data: {
            merchant_id: account.merchant_id,
            carrier_account_id: account.id,
            dedupe_key,
            provider_event_id: delivery.eventId,
            body_sha256,
            raw_body: new Uint8Array(raw),
            signed_at: delivery.signedAt,
            timestamp_text: delivery.timestampText,
            sender_signature: delivery.senderSignature,
          },
          select: SELECT,
        });
        return receipt(row, 'ACCEPTED');
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        const winner = await find();
        if (winner) return this.duplicate(winner, body_sha256);
      }
    }
    throw unavailable();
  }

  /** Same key and same bytes is a redelivery; same event id with other bytes conflicts (D5). */
  private duplicate(prior: Stored, body_sha256: string): WebhookReceipt {
    if (prior.body_sha256 !== body_sha256) throw conflict();
    return receipt(prior, 'DUPLICATE');
  }
}

function receipt(row: Stored, status: WebhookReceipt['status']): WebhookReceipt {
  return { event_id: row.id, status, received_at: row.received_at.toISOString() };
}

function conflict(): CanonicalApiException {
  return new CanonicalApiException(
    409,
    'IDEMPOTENCY_CONFLICT',
    'Mã sự kiện webhook đã được dùng cho nội dung khác',
    false
  );
}

/** Retryable: the carrier redelivers and the next attempt finds a settled ledger. */
function unavailable(): CanonicalApiException {
  return new CanonicalApiException(
    503,
    'SERVICE_UNAVAILABLE',
    'Chưa thể nhận webhook lúc này',
    true
  );
}
