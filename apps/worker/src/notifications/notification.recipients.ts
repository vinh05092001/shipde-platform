import { RoleEnum } from '@prisma/client';
import { NOTIFICATION_MATRIX_RULES, NotificationOutboxEnvelope } from '@shipde/contracts';
import { PrismaService } from '../prisma/prisma.service';

function matchesScope(scopes: string[] | null | undefined, requiredId: string | null): boolean {
  if (!requiredId) return true;
  if (!Array.isArray(scopes) || scopes.length === 0) return false;
  return scopes.includes('*') || scopes.includes(requiredId);
}

/** D4: the users who may receive this event. */
export async function resolveEligibleRecipients(
  prisma: PrismaService,
  envelope: NotificationOutboxEnvelope
) {
  const rule = NOTIFICATION_MATRIX_RULES[envelope.event];
  const users = await prisma.user.findMany({
    where: {
      merchant_id: envelope.merchant_id,
      role: { not: RoleEnum.PLATFORM_ADMIN },
    },
    select: {
      id: true,
      role: true,
      status: true,
      email: true,
      email_verified_at: true,
      custom_role_id: true,
      store_scopes: true,
      warehouse_scopes: true,
      carrier_account_scopes: true,
      notification_preferences: true,
      timezone: true,
    },
  });

  // Load custom role permissions for users that have a custom_role_id
  const customRoleIds = Array.from(
    new Set(users.map((u) => u.custom_role_id).filter((id): id is string => Boolean(id)))
  );
  const rolePermMap = new Map<string, Set<string>>();
  if (customRoleIds.length > 0 && rule.customRolePermission) {
    const perms = await prisma.rolePermission.findMany({
      where: {
        role_id: { in: customRoleIds },
        permission: { code: rule.customRolePermission },
      },
      select: { role_id: true, permission: { select: { code: true } } },
    });
    for (const p of perms) {
      const set = rolePermMap.get(p.role_id) || new Set<string>();
      set.add(p.permission.code);
      rolePermMap.set(p.role_id, set);
    }
  }

  const affectedUserId =
    envelope.event === 'EVT-COM-09-01'
      ? String((envelope.payload as any).affected_user_id || '')
      : null;

  return users.filter((u) => {
    if (u.role === RoleEnum.PLATFORM_ADMIN) return false;
    const statusLower = String(u.status || '').toLowerCase();
    if (statusLower === 'disabled' || statusLower === 'suspended') return false;

    // EVT-COM-09-01: affected user is always addressed regardless of role
    if (rule.includeAffectedUser && affectedUserId && u.id === affectedUserId) {
      return true;
    }

    const roleMatched =
      rule.eligibleBaseRoles.includes(u.role as any) ||
      Boolean(
        rule.customRolePermission &&
          u.custom_role_id &&
          rolePermMap.get(u.custom_role_id)?.has(rule.customRolePermission)
      );
    if (!roleMatched) return false;

    // Check every required scope dimension (D4)
    for (const dim of rule.scopeDimensions) {
      if (dim === 'branch_id' && !matchesScope(u.store_scopes, envelope.source.branch_id)) {
        return false;
      }
      if (
        dim === 'warehouse_id' &&
        !matchesScope(u.warehouse_scopes, envelope.source.warehouse_id)
      ) {
        return false;
      }
      if (
        dim === 'carrier_account_id' &&
        !matchesScope(u.carrier_account_scopes, envelope.source.carrier_account_id)
      ) {
        return false;
      }
    }

    return true;
  });
}
