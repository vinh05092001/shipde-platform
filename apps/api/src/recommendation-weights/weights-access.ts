import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isUserActiveStatus } from '../rbac/rbac.service';
import { INACTIVITY_DAYS } from '../session/session.service';

/** D5: ranking weights are read by anyone who may quote and select a carrier. */
export const VIEW_PERMISSION = 'shipment:quote_carrier';
/** D5: saving them is shop configuration (RBAC matrix: Owner A, ops manager S). */
export const EDIT_PERMISSION = 'iam:shop_config';

/** The session actor with its tenant resolved; platform sessions without a shop never get here. */
export type WeightsActor = ActorContext & { merchantId: string; userId: string };

type SessionRow = { status: string; is_revoked: boolean; expires_at: Date; last_active_at: Date };
type AccessReader = Pick<Prisma.TransactionClient, 'deviceSession' | 'user'>;

const DAY_MS = 24 * 60 * 60 * 1000;

function sessionInvalid(): never {
  throw new CanonicalApiException(
    401,
    'SESSION_INVALID',
    'Phiên làm việc đã hết hạn hoặc bị thu hồi',
    false,
    'LOGIN'
  );
}

export function forbidden(): never {
  throw new CanonicalApiException(403, 'FORBIDDEN', 'Bạn không có quyền với trọng số đề xuất');
}

/**
 * The rules SessionService.validateSession applies: ACTIVE, not revoked, before its absolute expiry
 * and active within the shared inactivity limit (D6).
 */
export function sessionLive(session: SessionRow | null, now = new Date()): boolean {
  if (!session || session.status !== 'ACTIVE' || session.is_revoked) return false;
  const idleSince = new Date(now.getTime() - INACTIVITY_DAYS * DAY_MS);
  return session.expires_at > now && session.last_active_at > idleSince;
}

/**
 * Re-checks, inside the caller's transaction and with plain reads, that the session behind the
 * request is still valid and its user is still an active member of the session shop (D6). The guard
 * ran earlier; a session revoked or expired since then gets 401 SESSION_INVALID with LOGIN.
 */
export async function assertLiveActor(db: AccessReader, actor: WeightsActor): Promise<void> {
  if (!actor.sessionId) sessionInvalid();
  const session = await db.deviceSession.findFirst({
    where: { id: actor.sessionId, user_id: actor.userId, merchant_id: actor.merchantId },
    select: { status: true, is_revoked: true, expires_at: true, last_active_at: true },
  });
  if (!sessionLive(session)) sessionInvalid();
  const user = await db.user.findFirst({
    where: { id: actor.userId, merchant_id: actor.merchantId },
    select: { status: true },
  });
  if (!isUserActiveStatus(user?.status)) forbidden();
}

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;

/**
 * The correlation id as an audit row or log line may keep it: a UUID (the form the server generates)
 * or null. A client may send any 8..128 character token, such as a phone number, and audit and log
 * records keep no client-supplied free text (no unnecessary personal data in logs).
 */
export function auditCorrelationId(correlationId: string): string | null {
  return UUID.test(correlationId) ? correlationId : null;
}
