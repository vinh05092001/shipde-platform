import { createHmac, timingSafeEqual } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';

export const TIMESTAMP_HEADER = 'x-shipde-webhook-timestamp';
export const SIGNATURE_HEADER = 'x-shipde-webhook-signature';
export const EVENT_ID_HEADER = 'x-shipde-webhook-id';
/** Deliveries signed more than five minutes before or after server time are replays (D3). */
export const TOLERANCE_SECONDS = 300;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^[0-9]{1,12}$/;
/** Versioned signature format: `v<positive integer>=<64 lowercase hex>` (D2/D9). */
const SIGNATURE = /^v([1-9][0-9]{0,5})=([0-9a-f]{64})$/;
/** No `:` so the signed prefix `v<version>:<timestamp>:<event id>:` splits only one way (D2). */
const EVENT_ID = /^[A-Za-z0-9._-]{1,128}$/;

type Headers = Record<string, string | string[] | undefined>;
export interface VerifiedDelivery {
  accountId: string;
  keyVersion: number;
  signedAt: Date;
  timestampText: string;
  senderSignature: string;
  eventId: string | null;
}

export function signatureRejected(): CanonicalApiException {
  // One answer for every authenticity failure, so a caller learns nothing about which part failed.
  return new CanonicalApiException(
    401,
    'WEBHOOK_SIGNATURE_INVALID',
    'Chữ ký webhook không hợp lệ hoặc đã hết hạn',
    false
  );
}

function header(headers: Headers, name: string): string | undefined {
  const value = headers[name];
  return typeof value === 'string' ? value : undefined;
}

/** The exact bytes the carrier signs: `v<version>:<timestamp>:<event id or empty>:` then the raw body. */
export function signedContent(
  timestamp: string,
  eventId: string | null,
  raw: Buffer,
  version = 1
): Buffer {
  return Buffer.concat([Buffer.from(`v${version}:${timestamp}:${eventId ?? ''}:`, 'utf8'), raw]);
}

export function sign(
  secret: Buffer,
  timestamp: string,
  eventId: string | null,
  raw: Buffer,
  version = 1
) {
  return createHmac('sha256', secret)
    .update(signedContent(timestamp, eventId, raw, version))
    .digest('hex');
}

/**
 * Verifies a delivery before any database read (D2, D3, D9). The account id, timestamp and
 * versioned signature are type- and format-checked first; the HMAC comparison is constant-time
 * over equal-length buffers. A malformed event id is input, not authenticity, so it is a 400.
 */
export function verifyDelivery(
  secretFor: (accountId: string, version: number) => Buffer,
  accountId: string,
  headers: Headers,
  raw: Buffer,
  nowMs: number
): VerifiedDelivery {
  const eventId = header(headers, EVENT_ID_HEADER) ?? null;
  if (headers[EVENT_ID_HEADER] !== undefined && (eventId === null || !EVENT_ID.test(eventId))) {
    const message = 'Mã sự kiện webhook không hợp lệ';
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', message, false, undefined, [
      { field: EVENT_ID_HEADER, code: 'INVALID', message },
    ]);
  }
  const timestamp = header(headers, TIMESTAMP_HEADER);
  const senderSignature = header(headers, SIGNATURE_HEADER) ?? '';
  const match = SIGNATURE.exec(senderSignature);
  const keyVersion = match ? Number(match[1]) : 0;
  const provided = match?.[2];
  if (!UUID.test(accountId) || !timestamp || !TIMESTAMP.test(timestamp) || !provided) {
    throw signatureRejected();
  }
  const signedAtSeconds = Number(timestamp);
  if (Math.abs(nowMs / 1000 - signedAtSeconds) > TOLERANCE_SECONDS) throw signatureRejected();
  const normalizedAccountId = accountId.toLowerCase();
  const expected = Buffer.from(
    sign(secretFor(normalizedAccountId, keyVersion), timestamp, eventId, raw, keyVersion)
  );
  if (!timingSafeEqual(expected, Buffer.from(provided))) throw signatureRejected();
  return {
    accountId: normalizedAccountId,
    keyVersion,
    signedAt: new Date(signedAtSeconds * 1000),
    timestampText: timestamp,
    senderSignature,
    eventId,
  };
}
