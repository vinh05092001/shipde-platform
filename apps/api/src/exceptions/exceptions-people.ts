import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import { type RbacService, isUserActiveStatus } from '../rbac/rbac.service';

type Tx = Prisma.TransactionClient;

/** D27: at most this many shop users are considered for the assignee picker. */
export const MAX_ASSIGNEES = 500;

/** A display name only: a blank name is left out, and no email, phone or role is ever sent. */
const displayName = (name: string) => name.trim();

/**
 * D27: display names of the page's owners, read from this shop's users only, so an owner id that
 * names another shop's user (or nobody) gets no name. Keyed by the lowercase user id.
 */
export async function assigneeNames(
  tx: Tx,
  merchant_id: string,
  ids: (string | null)[]
): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return {};
  const users = await tx.user.findMany({
    where: { merchant_id, id: { in: wanted } },
    select: { id: true, full_name: true },
  });
  const names: Record<string, string> = {};
  for (const user of users) {
    const name = displayName(user.full_name);
    if (name) names[user.id.toLowerCase()] = name;
  }
  return names;
}

/**
 * D27: the shop's people who may own an exception case: active users of this shop (never a
 * platform operator) holding `permission`, as the assignment command requires (FEAT-EXC-03 D4),
 * ordered by name then id. Per-case scope is still checked when a case is assigned.
 */
export async function assignableUsers(
  tx: Tx,
  rbac: RbacService,
  merchant_id: string,
  permission: string
): Promise<{ id: string; display_name: string }[]> {
  const users = await tx.user.findMany({
    where: { merchant_id, role: { not: 'PLATFORM_ADMIN' } },
    select: { id: true, full_name: true, role: true, custom_role_id: true, status: true },
    orderBy: [{ full_name: 'asc' }, { id: 'asc' }],
    take: MAX_ASSIGNEES,
  });
  // Users sharing a role and custom role share permissions: one lookup per pair.
  const held = new Map<string, boolean>();
  const out: { id: string; display_name: string }[] = [];
  for (const user of users) {
    const name = displayName(user.full_name);
    if (!name || !isUserActiveStatus(user.status)) continue;
    const key = `${user.role}:${user.custom_role_id ?? ''}`;
    if (!held.has(key)) {
      const actor: ActorContext = {
        userId: user.id,
        merchantId: merchant_id,
        role: user.role,
        customRoleId: user.custom_role_id ?? undefined,
      };
      const permissions = await rbac.getActorPermissions(actor, tx, { tenantPinned: true });
      held.set(key, permissions.includes(permission));
    }
    if (held.get(key)) out.push({ id: user.id.toLowerCase(), display_name: name });
  }
  return out;
}
