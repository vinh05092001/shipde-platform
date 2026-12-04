import type { RoleConfiguration, ShellProfile } from '@/components/shell/navigation';
import { isRecord } from './exceptions-api';
import { isTimestamp } from './timestamp';

/**
 * Strict decoders for the two answers the access check reads (D11, review round 9), derived field
 * by field from docs/product-spec/contracts/openapi.yaml: `GetMeResponse` (UserProfile,
 * NotificationPreferences, Meta) and `RolesResponse` (RoleItem, PermissionItem, Meta). Every field
 * is checked, not only the ones the shell uses: required keys must be present, every present key
 * must have its published type and format (uuid, email, date-time, integer minimum), and `null` is
 * accepted only where the schema says `nullable: true`. None of these schemas sets
 * `additionalProperties: false`, so unknown keys are allowed. Anything else is off-contract and
 * the access check answers with an error and retry (AC-EXC-02-08).
 */

type Json = Record<string, unknown>;
type Check = (v: unknown) => boolean;
interface Field {
  check: Check;
  required?: boolean;
  nullable?: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** ajv-formats' `email` (fast mode): the format the contract tests validate against. */
const EMAIL =
  /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;

const isString: Check = (v) => typeof v === 'string';
const isBoolean: Check = (v) => typeof v === 'boolean';
/** OpenAPI `integer` with no format: any JSON integer, as for `priority_score` (D11). */
const isInteger: Check = (v) => Number.isInteger(v);
const isCount: Check = (v) => Number.isInteger(v) && (v as number) >= 0;
const isUuid: Check = (v) => typeof v === 'string' && UUID.test(v);
const isEmail: Check = (v) => typeof v === 'string' && EMAIL.test(v);
const arrayOf =
  (item: Check): Check =>
  (v) =>
    Array.isArray(v) && v.every(item);

/** An object schema: required keys present, every listed key valid, unknown keys allowed. */
const object =
  (fields: Record<string, Field>): Check =>
  (v) => {
    if (!isRecord(v)) return false;
    return Object.entries(fields).every(([key, field]) => {
      if (!Object.hasOwn(v, key)) return !field.required;
      const value = (v as Json)[key];
      if (value === null) return field.nullable === true;
      return field.check(value);
    });
  };

const req = (check: Check): Field => ({ check, required: true });
const opt = (check: Check): Field => ({ check });
const nul = (check: Check): Field => ({ check, nullable: true });

const meta = object({ correlation_id: req(isString) });

const notificationPreferences = object({
  channels: opt(object({ email: opt(isBoolean), in_app: opt(isBoolean), push: opt(isBoolean) })),
  digest_window_minutes: opt(isInteger),
  subscriptions: opt(
    object(
      Object.fromEntries(
        [
          'delivery_fail',
          'rate_discrepancy',
          'cod_overdue',
          'claim_deadline_warning',
          'abnormal_return',
          'security_alerts',
          'create_unknown',
        ].map((key) => [key, opt(isBoolean)])
      )
    )
  ),
});

/** UserProfile. */
const userProfile = object({
  id: req(isUuid),
  merchant_id: nul(isUuid),
  email: nul(isEmail),
  email_usable: opt(isBoolean),
  phone: nul(isString),
  full_name: req(isString),
  role: req(isString),
  status: opt(isString),
  avatar_url: nul(isString),
  language: req(isString),
  timezone: req(isString),
  default_warehouse_id: nul(isUuid),
  store_scopes: opt(arrayOf(isString)),
  warehouse_scopes: opt(arrayOf(isString)),
  custom_role_id: nul(isUuid),
  notification_preferences: opt(notificationPreferences),
  merchant: nul(object({ id: opt(isUuid), name: opt(isString) })),
  created_at: opt(isTimestamp),
});

/** GetMeResponse: `data` required, `meta` optional. */
const getMeResponse = object({ data: req(userProfile), meta: opt(meta) });

/** PermissionItem. */
const permissionItem = object({
  id: req(isUuid),
  code: req(isString),
  name: req(isString),
  description: nul(isString),
  category: req(isString),
});

/** RoleItem. */
const roleItem = object({
  id: req(isUuid),
  code: nul(isString),
  name: req(isString),
  description: nul(isString),
  is_system: req(isBoolean),
  merchant_id: nul(isUuid),
  permissions_count: req(isCount),
  permissions: req(arrayOf(permissionItem)),
  user_count: req(isCount),
  created_at: req(isTimestamp),
  updated_at: req(isTimestamp),
});

/** RolesResponse: `data` (`roles` required, `can_manage_roles` optional) and `meta` required. */
const rolesResponse = object({
  data: req(object({ roles: req(arrayOf(roleItem)), can_manage_roles: opt(isBoolean) })),
  meta: req(meta),
});

/** The /me profile the shell resolves permissions from, or null when off-contract. */
export function decodeMe(body: unknown): (ShellProfile & { id: string }) | null {
  return getMeResponse(body) ? ((body as Json).data as ShellProfile & { id: string }) : null;
}

/** The /roles list, or null when off-contract. */
export function decodeRoles(body: unknown): RoleConfiguration[] | null {
  return rolesResponse(body) ? ((body as { data: Json }).data.roles as RoleConfiguration[]) : null;
}
