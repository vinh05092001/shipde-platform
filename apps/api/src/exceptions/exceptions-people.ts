import type { Prisma } from '@prisma/client';
import type { ActorContext } from '../rbac/rbac.dto';
import { type RbacService, isUserActiveStatus } from '../rbac/rbac.service';

type Tx = Prisma.TransactionClient;

/** D27: at most this many possible owners are listed for the assignee picker. */
export const MAX_ASSIGNEES = 500;

/**
 * D27: an active user of this shop, as `isUserActiveStatus` reads it (the stored status is compared
 * case-insensitively here and checked again exactly below). Deactivated, suspended, pending or
 * removed users never get a name or a place in the picker.
 */
const activeIn = (merchant_id: string) =>
  ({
    merchant_id,
    status: { equals: 'active', mode: 'insensitive' },
  }) satisfies Prisma.UserWhereInput;

/** A display name only: a blank name is left out, and no email, phone or role is ever sent. */
const displayName = (name: string) => name.trim();

/**
 * D27: display names of the page's owners, read from this shop's active users only, so an owner
 * id that names another shop's user, an inactive or removed user (or nobody) gets no name. Keyed
 * by the lowercase user id.
 */
export async function assigneeNames(
  tx: Tx,
  merchant_id: string,
  ids: (string | null)[]
): Promise<Record<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  if (wanted.length === 0) return {};
  const users = await tx.user.findMany({
    where: { ...activeIn(merchant_id), id: { in: wanted } },
    select: { id: true, full_name: true, status: true },
  });
  const names: Record<string, string> = {};
  for (const user of users) {
    const name = displayName(user.full_name);
    if (name && isUserActiveStatus(user.status)) names[user.id.toLowerCase()] = name;
  }
  return names;
}

/**
 * D27: the shop's people who may own an exception case: active users of this shop (never a
 * platform operator) whose role holds `permission`, as the assignment command requires
 * (FEAT-EXC-03 D4), ordered by name then id. Permissions come from the role and custom role, so
 * the roles that hold it are found first and the users are then read with every filter in the
 * query, before the cap. Per-case scope is still checked when a case is assigned.
 */
export async function assignableUsers(
  tx: Tx,
  rbac: RbacService,
  merchant_id: string,
  permission: string
): Promise<{ id: string; display_name: string }[]> {
  const base = { ...activeIn(merchant_id), role: { not: 'PLATFORM_ADMIN' as const } };
  const pairs = await tx.user.groupBy({
    by: ['role', 'custom_role_id'],
    where: base,
    orderBy: [{ role: 'asc' }, { custom_role_id: 'asc' }],
  });
  const holding: Prisma.UserWhereInput[] = [];
  for (const pair of pairs) {
    // No user id: the permissions of the role pair itself, not of one stored user row.
    const actor: ActorContext = {
      userId: '',
      merchantId: merchant_id,
      role: pair.role,
      customRoleId: pair.custom_role_id,
    };
    const permissions = await rbac.getActorPermissions(actor, tx, { tenantPinned: true });
    if (permissions.includes(permission))
      holding.push({ role: pair.role, custom_role_id: pair.custom_role_id });
  }
  // An empty list of roles must deny, never widen to every user.
  if (holding.length === 0) return [];
  const users = await tx.user.findMany({
    where: { ...base, OR: holding, NOT: { full_name: '' } },
    select: { id: true, full_name: true, status: true },
    orderBy: [{ full_name: 'asc' }, { id: 'asc' }],
    take: MAX_ASSIGNEES,
  });
  return users
    .filter((user) => isUserActiveStatus(user.status) && displayName(user.full_name) !== '')
    .map((user) => ({ id: user.id.toLowerCase(), display_name: displayName(user.full_name) }));
}
