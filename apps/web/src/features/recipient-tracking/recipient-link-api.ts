import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RecipientTrackingLinkResponse } from '@shipde/contracts';
import type { TrackingSession } from '../tracking/session-end';

export type RecipientTrackingLink = RecipientTrackingLinkResponse['data'];
import {
  API_BASE,
  hasKeys,
  isRecord,
  isTimestamp,
  isUuid,
  sameUuid,
  storedSessionToken,
  TrackingError,
  type TrackingFailureKind,
} from '../tracking/tracking-api';

/** OpenAPI `RecipientTrackingLink.token` pattern: 32 random bytes as unpadded base64url (43 chars). */
export const RECIPIENT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const LINK_KEYS = ['link_id', 'shipment_id', 'token', 'expires_at'] as const;
const ROOT_KEYS = ['data', 'meta'] as const;
const META_KEYS = ['correlation_id'] as const;

const FAILURE_BY_STATUS: Record<number, TrackingFailureKind> = {
  401: 'session',
  403: 'forbidden',
  404: 'not_found',
};

export interface IssuedRecipientLink {
  link: RecipientTrackingLink;
  correlationId: string;
}

export type IssueAnswer = { issued: IssuedRecipientLink } | { caught: unknown };
export type SettledIssue =
  | { kind: 'issued'; issued: IssuedRecipientLink }
  | { kind: 'error'; error: TrackingError };

export const isRecipientToken = (value: unknown): value is string =>
  typeof value === 'string' && RECIPIENT_TOKEN_PATTERN.test(value);

/**
 * Strict closed-schema decode of `RecipientTrackingLinkResponse` bound to `shipmentId`.
 * Never echoes raw token values or upstream text on rejection.
 */
export function decodeIssuedRecipientLink(
  body: unknown,
  shipmentId: string
): IssuedRecipientLink | null {
  if (!isRecord(body) || !hasKeys(body, ROOT_KEYS)) return null;
  if (!isRecord(body.meta) || !hasKeys(body.meta, META_KEYS)) return null;
  const correlationId = body.meta.correlation_id;
  if (typeof correlationId !== 'string' || correlationId === '') return null;
  const data = body.data;
  if (!isRecord(data) || !hasKeys(data, LINK_KEYS)) return null;
  const valid =
    isUuid(data.link_id) &&
    sameUuid(data.shipment_id, shipmentId) &&
    isRecipientToken(data.token) &&
    isTimestamp(data.expires_at);
  if (!valid) return null;
  const response = body as unknown as RecipientTrackingLinkResponse;
  return { link: response.data, correlationId };
}

/**
 * Builds the same-origin `/recipient-tracking/{token}` URL purely in memory.
 * Rejects malformed tokens and non-http(s) or non-origin base strings.
 */
export function buildRecipientTrackingUrl(token: string, origin?: string): string | null {
  if (!isRecipientToken(token)) return null;
  const rawOrigin = origin ?? (typeof window !== 'undefined' ? window.location.origin : '');
  if (!rawOrigin || rawOrigin === 'null') return null;
  try {
    const parsed = new URL(rawOrigin);
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.origin !== rawOrigin
    ) {
      return null;
    }
    return `${parsed.origin}/recipient-tracking/${token}`;
  } catch {
    return null;
  }
}

/**
 * Settles a POST response against the session that started it.
 * If another tab replaced or cleared the stored session, or if a 401 belongs to an earlier
 * sign-in generation, the answer is dropped whole (no token, no correlation id).
 */
export function settleIssueAnswer(
  answer: IssueAnswer,
  session: TrackingSession,
  onSessionInvalid: (correlationId: string | null, session: TrackingSession) => boolean
): SettledIssue {
  if (storedSessionToken() !== session.token) {
    return { kind: 'error', error: new TrackingError('session_changed') };
  }
  if ('issued' in answer) return { kind: 'issued', issued: answer.issued };
  const error =
    answer.caught instanceof TrackingError ? answer.caught : new TrackingError('unavailable');
  if (error.kind === 'session' && !onSessionInvalid(error.correlationId, session)) {
    return { kind: 'error', error: new TrackingError('session_changed') };
  }
  return { kind: 'error', error };
}

/**
 * POST /api/v1/shipments/{id}/recipient-links (createRecipientTrackingLink).
 * Bodyless write, cache no-store, no-referrer, no redirects, no automatic retry.
 * Non-201 failures are classified from the status line alone; server error text is never surfaced.
 */
export async function issueRecipientTrackingLink(
  token: string,
  shipmentId: string,
  signal: AbortSignal
): Promise<IssuedRecipientLink> {
  if (!isUuid(shipmentId)) throw new TrackingError('unavailable');
  let response: Response;
  try {
    response = await fetch(
      `${API_BASE}/api/v1/shipments/${encodeURIComponent(shipmentId)}/recipient-links`,
      {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
        },
      }
    );
  } catch (error) {
    if (signal.aborted) throw error;
    throw new TrackingError('unavailable');
  }
  const headerCorrelation = response.headers.get('x-correlation-id');
  if (response.status !== 201) {
    throw new TrackingError(FAILURE_BY_STATUS[response.status] ?? 'unavailable', headerCorrelation);
  }
  const body: unknown = await response.json().catch(() => null);
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  const issued = decodeIssuedRecipientLink(body, shipmentId);
  if (!issued) throw new TrackingError('unavailable', headerCorrelation);
  return issued;
}
