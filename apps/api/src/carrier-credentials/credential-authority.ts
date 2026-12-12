import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { CONNECT_PERMISSION } from '../carrier-accounts/carrier-account-scope';
import {
  assertCarrierSupport,
  type CarrierSupport,
} from '../carrier-accounts/carrier-support-access';
import type { ActorContext } from '../rbac/rbac.dto';
import { isMfaAssuranceFresh, type RbacService } from '../rbac/rbac.service';

export async function authorizeCredentialChange(
  tx: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  support?: CarrierSupport
) {
  if (support) {
    await assertCarrierSupport(tx, actor, support, true);
    const session = await tx.deviceSession.findUniqueOrThrow({
      where: { id: actor.sessionId },
      select: { auth_assurance: true, mfa_verified_at: true },
    });
    return requireFreshMfa(session.auth_assurance, session.mfa_verified_at);
  }
  const { actorSnapshot } = await rbac.lockAndAuthorizeActor(tx, actor, [CONNECT_PERMISSION]);
  if (actorSnapshot.role !== 'OWNER' || actorSnapshot.customRoleId) {
    throw new CanonicalApiException(403, 'FORBIDDEN', 'Chỉ chủ cửa hàng được đổi thông tin');
  }
  requireFreshMfa(actorSnapshot.authAssurance, actorSnapshot.mfaVerifiedAt);
}

function requireFreshMfa(assurance?: string, at?: Date | string | null) {
  if (!isMfaAssuranceFresh(assurance, at)) {
    throw new CanonicalApiException(
      403,
      'MFA_FRESH_AUTH_REQUIRED',
      'Vui lòng xác thực lại hai yếu tố'
    );
  }
}
