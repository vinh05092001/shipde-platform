/**
 * The system Owner (role OWNER without a custom role) is shop-wide (FEAT-WH-01 "OWNER ... can access
 * any warehouse in their merchant"; RBAC matrix Owner = A). Registration leaves the Owner's stored
 * `warehouse_scopes`/`store_scopes` empty, so every scope check resolves the Owner to `*` here rather
 * than trusting the stored list. An Owner with a custom role and every other user keep exactly their
 * stored grants. Callers still filter every query by the session's `merchant_id`.
 */
export type ScopeHolder = {
  role?: string | null;
  custom_role_id?: string | null;
};

export function isSystemOwner(user: ScopeHolder | null | undefined): boolean {
  return user?.role === 'OWNER' && !user.custom_role_id;
}

/** The scopes a scope check should use: `['*']` for the system Owner, else the stored list. */
export function effectiveScopes(
  user: ScopeHolder | null | undefined,
  stored: string[] | null | undefined
): string[] {
  return isSystemOwner(user) ? ['*'] : (stored ?? []);
}
