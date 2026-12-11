import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { CanonicalApiException } from '../auth/auth.service';
import { uuid } from '../carrier-accounts/carrier-account-input';
import { checkResult } from '../tracking-poll/poll-policy';
import { readGhtkBody, parseGhtkScan } from './webhook-payload';
import { signatureRejected } from './webhook-signature';

// https://api.ghtk.vn/docs/submit-order/webhook/ documents a partner-configured URL,
// not an HMAC. Use a GHTK-only credential instead of disclosing the generic signing key.
const LABEL = 'shipde:ghtk:native-status-callback:v1';

export function ghtkCallbackCredential(signingKey: Buffer): Buffer {
  return createHmac('sha256', signingKey).update(LABEL).digest();
}

export function verifyGhtkQueryHash(
  secretFor: (id: string, version: number) => Buffer,
  id: string,
  hash: unknown
) {
  const match = typeof hash === 'string' ? /^v([1-9][0-9]{0,5})\.([a-f0-9]{64})$/.exec(hash) : null;
  if (!uuid.test(id) || !match || match[0] !== hash) throw signatureRejected();
  const accountId = id.toLowerCase();
  const version = Number(match[1]);
  if (
    !timingSafeEqual(
      ghtkCallbackCredential(secretFor(accountId, version)),
      Buffer.from(match[2], 'hex')
    )
  )
    throw signatureRejected();
  return { accountId, version, token: match[2] };
}

export function readGhtkCallback(
  raw: Buffer,
  media: 'json' | 'form',
  token: string,
  nowMs: number
) {
  const body = readGhtkBody(raw, media);
  const scan = parseGhtkScan(body);
  const invalid = () =>
    new CanonicalApiException(400, 'VALIDATION_ERROR', 'Dữ liệu trạng thái GHTK không hợp lệ');
  if (
    !body ||
    Object.hasOwn(body, 'hash') ||
    raw.includes(token) ||
    JSON.stringify(body).includes(token) ||
    scan.kind !== 'SCANS' ||
    !/^(?:0|-?[1-9]\d{0,8})$/.test(scan.events[0].raw_status) ||
    checkResult({ kind: 'EVENTS', events: scan.events }, nowMs).kind !== 'EVENTS'
  )
    throw invalid();
  const [event] = scan.events;
  // Use the actual instant, not whether the carrier wrote +07:00 or Z. Same identity with
  // rewritten bytes still uses the shared D5 conflict, not a fabricated second delivery.
  const id = [scan.trackingCode, String(Number(event.raw_status)), event.occurred_at.toISOString()];
  return 'ghtk-' + createHash('sha256').update(JSON.stringify(id)).digest('hex');
}
