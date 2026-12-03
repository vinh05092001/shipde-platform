import { RoleEnum } from '@prisma/client';
import { UserStatus, type AuditLogItem, type components } from '@shipde/contracts';
import type { FormattedBranch } from '../branches/branches.dto';
import { PLATFORM_PERMISSIONS } from '../rbac/rbac.constants';
import { isUuid } from './audit-log-query';

type Changes = Pick<AuditLogItem, 'before' | 'after' | 'protected_changes'>;
type Disclosed = NonNullable<AuditLogItem['after']>;
type Value = Disclosed[string];
/** Returns the value to disclose, or undefined when the recorded value is not of the field's shape. */
type Rule = (value: unknown) => Value | undefined;

/** A closed set of server-defined names, matched exactly as recorded. */
const oneOf =
  (names: readonly string[]): Rule =>
  (value) =>
    typeof value === 'string' && names.includes(value) ? value : undefined;

/** Every key of a value union, checked by the compiler so the list follows the writers' type. */
const members = <T extends string>(all: Record<T, true>) => Object.keys(all) as T[];

const flag: Rule = (value) => (typeof value === 'boolean' ? value : undefined);

/** Scope lists hold the shop's own branch or warehouse UUIDs or `*`; anything else withholds the field. */
const scopes: Rule = (value) =>
  Array.isArray(value) &&
  value.length <= 100 &&
  value.every((scope) => scope === '*' || isUuid(scope))
    ? value.map((scope: string) => scope.toLowerCase())
    : undefined;

const permissionCodes = new Set(PLATFORM_PERMISSIONS.map((permission) => permission.code));
const permissions: Rule = (value) =>
  Array.isArray(value) &&
  value.length <= permissionCodes.size &&
  value.every((code) => typeof code === 'string' && permissionCodes.has(code))
    ? [...value]
    : undefined;

const roleId: Rule = (value) =>
  value === null ? null : isUuid(value) ? value.toLowerCase() : undefined;

/**
 * Values the writers record, derived from their sources: User status is the shared UserStatus set,
 * stored lower case (bulk-audit) and upper-cased by users.service (`status.toUpperCase()`, DISABLED);
 * role is the Prisma RoleEnum of the user row; branch status and carrier permission profile are the
 * DTO and contract unions the services write.
 */
const USER_STATUSES = Object.values(UserStatus).flatMap((status) => [status, status.toUpperCase()]);
const ROLES = Object.values(RoleEnum);
const BRANCH_STATUSES = members<FormattedBranch['status']>({ ACTIVE: true, INACTIVE: true });
const CARRIER_PROFILES = members<components['schemas']['CarrierPermissionProfile']>({
  OBSERVE: true,
  ACTION: true,
});

/**
 * Per-type field allowlist (A2 D8). Only state names, flags and the shop's own UUID references are
 * disclosed; names, addresses, phones, emails, descriptions and every unlisted field stay withheld.
 * Types are matched exactly as recorded, like the `entity_type` filter.
 */
const ALLOWLIST = new Map<string, Map<string, Rule>>([
  [
    'branch',
    new Map([
      ['status', oneOf(BRANCH_STATUSES)],
      ['is_default', flag],
    ]),
  ],
  [
    'User',
    new Map([
      ['status', oneOf(USER_STATUSES)],
      ['role', oneOf(ROLES)],
      ['store_scopes', scopes],
      ['warehouse_scopes', scopes],
      ['carrier_account_scopes', scopes],
      ['custom_role_id', roleId],
    ]),
  ],
  ['Role', new Map([['permissions', permissions]])],
  ['carrier_account', new Map([['permission_profile', oneOf(CARRIER_PROFILES)]])],
]);

/** Metadata stored beside the change, never a changed field: not counted as withheld. */
const METADATA = new Set(['correlation_id']);

function snapshot(value: unknown): Record<string, unknown> | null | undefined {
  if (value === null || value === undefined) return null;
  return typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** One side of the change; `withheld` is set when a recorded field could not be disclosed. */
function disclose(rules: Map<string, Rule> | undefined, value: unknown) {
  const recorded = snapshot(value);
  if (recorded === undefined) return { shown: null, withheld: true };
  if (recorded === null) return { shown: null, withheld: false };
  const shown: Disclosed = {};
  let withheld = false;
  for (const key of Object.keys(recorded)) {
    if (METADATA.has(key)) continue;
    const rule = rules?.get(key);
    const safe = rule ? rule(recorded[key]) : undefined;
    if (safe === undefined) withheld = true;
    else shown[key] = safe;
  }
  return { shown: Object.keys(shown).length ? shown : null, withheld };
}

/** Masked before/after view of one stored row (A2). Stored snapshots are untrusted display input. */
export function projectChanges(entityType: string, oldValue: unknown, newValue: unknown): Changes {
  const rules = ALLOWLIST.get(entityType);
  const before = disclose(rules, oldValue);
  const after = disclose(rules, newValue);
  return {
    before: before.shown,
    after: after.shown,
    protected_changes: before.withheld || after.withheld,
  };
}
