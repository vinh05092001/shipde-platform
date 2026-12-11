import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { checkResult } from '../tracking-poll/poll-policy';
import { parseGhnScan } from './webhook-payload';
import { signatureRejected } from './webhook-signature';

const AUTHORIZATION = /^Bearer v([1-9][0-9]{0,5})\.([0-9a-f]{64})$/i;
const LABEL = 'shipde:ghn:native-status-callback:v1';

/** Derive a provider-only credential; GHN never receives the general signing key. */
export function ghnCallbackCredential(signingKey: Buffer): Buffer {
  return createHmac('sha256', signingKey).update(LABEL).digest();
}

export function verifyGhnAuthorization(
  secretFor: (id: string, version: number) => Buffer,
  id: string,
  header: unknown
) {
  const match = typeof header === 'string' ? AUTHORIZATION.exec(header) : null;
  if (!uuid.test(id) || !match || match[2] !== match[2].toLowerCase()) throw signatureRejected();
  const accountId = id.toLowerCase();
  const version = Number(match[1]);
  const token = match[2];
  if (
    !timingSafeEqual(
      ghnCallbackCredential(secretFor(accountId, version)),
      Buffer.from(token, 'hex')
    )
  ) {
    throw signatureRejected();
  }
  return { accountId, version, token };
}

export function readGhnCallback(body: Record<string, unknown>, nowMs: number) {
  const { ShopID: shopId, Type: type } = body;
  const scan = parseGhnScan(body);
  if (
    typeof shopId !== 'number' ||
    !Number.isSafeInteger(shopId) ||
    shopId <= 0 ||
    (type !== 'create' && type !== 'switch_status') ||
    scan.kind !== 'SCANS' ||
    checkResult({ kind: 'EVENTS', events: scan.events }, nowMs).kind !== 'EVENTS'
  ) {
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Dữ liệu trạng thái GHN không hợp lệ');
  }
  const hash = createHash('sha256').update(JSON.stringify([scan.trackingCode, type, body.Time]));
  return { shopId, eventId: 'ghn-' + hash.digest('hex') };
}
