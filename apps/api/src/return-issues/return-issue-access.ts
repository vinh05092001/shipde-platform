import { resolveReturnScope, returnScopes } from '../attachments/return-scope';
import { isUuid } from '../orders/order-input';
import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { returnNotFound } from './return-issue-input';

type ScopeProbe = Parameters<typeof resolveReturnScope>[2];
export type ReturnScopes = Awaited<ReturnType<typeof returnScopes>>;

/**
 * The exact-row scope check (D5, D18): authorize only the return whose ID is `returnId`, never a
 * return whose tracking code happens to equal it (`exactId`). Out of scope is 403 SCOPE_FORBIDDEN.
 */
export async function authorizeReturnRow(
  prisma: Prisma.TransactionClient,
  actor: ActorContext,
  scopes: ReturnScopes,
  returnId: string
): Promise<void> {
  const probe = { entity_id: returnId } as ScopeProbe;
  await resolveReturnScope(prisma, actor, probe, scopes, { exactId: true });
}

/**
 * The checks every return issue case operation runs before its own work (D5, D8): permission 403,
 * a malformed, unknown or other-shop return 404, then the scope of the exact row the path names
 * 403.
 */
export async function authorizeReturn(
  prisma: Prisma.TransactionClient,
  rbac: RbacService,
  actor: ActorContext,
  returnId: string,
  options: { readSnapshot?: boolean } = {}
) {
  const scopes = await returnScopes(prisma, rbac, actor, options);
  if (!isUuid(returnId)) throw returnNotFound();
  const found = await prisma.returnRecord.findFirst({
    where: { id: returnId, merchant_id: actor.merchantId },
    select: { id: true },
  });
  if (!found) throw returnNotFound();
  await authorizeReturnRow(prisma, actor, scopes, found.id);
  return { returnId: found.id, scopes };
}
