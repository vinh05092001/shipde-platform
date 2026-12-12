import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { uuid } from './carrier-account-input';
import { accountScope, assertLiveSession, forbidden, loadGrants } from './carrier-account-scope';
import { assertCarrierSupport, type CarrierSupport } from './carrier-support-access';
import { supportAccessRequired } from '../support-access/support-grant.guard';
import { view } from './connection-test-input';

function notFound(): never {
  throw new CanonicalApiException(404, 'NOT_FOUND', 'Không tìm thấy yêu cầu kết nối');
}

/** Read the exact queued command with current grants. Never open a vault or start a probe here. */
export async function readConnectResult(
  db: PrismaService,
  authority: RbacService | CarrierSupport,
  actor: ActorContext,
  accountId: string,
  commandId: string
) {
  const merchant_id = actor.merchantId;
  if (!merchant_id) forbidden();
  if (!uuid.test(accountId) || !uuid.test(commandId))
    throw new CanonicalApiException(400, 'VALIDATION_ERROR', 'Yêu cầu kết nối không hợp lệ');

  return db.$transaction(
    async (tx) => {
      const support = 'grantId' in authority;
      if (!support) await assertLiveSession(tx, actor);
      const grants = support
        ? (await assertCarrierSupport(tx, actor, authority, false)).grants
        : await loadGrants(tx, actor, new Set(await authority.getActorPermissions(actor, tx)));
      const account = await tx.carrierAccount.findFirst({
        where: {
          AND: [{ merchant_id, id: accountId.toLowerCase() }, accountScope(grants)],
        },
        select: { id: true, status: true },
      });
      if (!account && support) throw supportAccessRequired();
      if (!account) notFound();
      const row = await tx.carrierTestRequest.findFirst({
        where: {
          merchant_id,
          id: commandId.toLowerCase(),
          account_id: account.id,
          operation: 'CONNECT',
        },
        select: {
          id: true,
          account_id: true,
          status: true,
          account_status: true,
          checked_at: true,
          latency_ms: true,
          error_code: true,
          capabilities: true,
        },
      });
      if (!row) notFound();
      return view(row, row.account_status ?? account.status);
    },
    { isolationLevel: 'RepeatableRead' }
  );
}
