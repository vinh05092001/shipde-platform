import type { Prisma } from '@prisma/client';
import {
  BulkItemStatus,
  type BulkActionItemResult,
  type BulkActionResponseData,
} from '@shipde/contracts';
import { auditCorrelationId } from '../audit/audit-correlation';
import { maskedContact } from './bulk-audit';
import { auditScopes } from './bulk-scope.executor';
import { authorizeUser, type BulkActor } from './bulk-user.executor';

/**
 * Column order of the users export (FEAT-COM-03 A3, AC-COM-03-12). Every personal identifier is
 * masked: name, email and phone; scope lists keep only UUID and wildcard grants, as in the audit.
 */
export const USER_EXPORT_HEADERS = [
  'id',
  'full_name_masked',
  'email_masked',
  'phone_masked',
  'role',
  'status',
  'store_scopes',
  'warehouse_scopes',
  'created_at',
] as const;

// Leading characters a spreadsheet may skip before it decides a cell is a formula: whitespace,
// controls, format characters and every Unicode Default_Ignorable_Code_Point (zero-width).
const IGNORED_PREFIX = /^[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]*/u;
const FORMULA_START = /^[=+\-@＝＋－＠]/u;

/**
 * One RFC 4180 field. A value that a spreadsheet would read as a formula (=, +, - or @, also
 * full-width, possibly after leading whitespace or control characters) or that starts with a
 * tab or line break gets a leading apostrophe so it stays text (CSV injection). Fields holding a
 * comma, quote or line break are quoted with inner quotes doubled.
 */
export function csvCell(value: string | null | undefined): string {
  let text = value ?? '';
  const rest = text.replace(IGNORED_PREFIX, '');
  if (FORMULA_START.test(rest) || /^[\t\r\n]/u.test(text)) text = `'${text}`;
  return /[",\r\n]/u.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

const USER_EXPORT_SELECT = {
  id: true,
  full_name: true,
  email: true,
  phone: true,
  role: true,
  status: true,
  store_scopes: true,
  warehouse_scopes: true,
  created_at: true,
} as const;
type ExportRow = Prisma.UserGetPayload<{ select: typeof USER_EXPORT_SELECT }>;

/** Keeps the first character of each word and hides the rest (`Nguyễn Văn An` → `N*** V*** A***`). */
export function maskedName(value: string | null | undefined): string {
  return (value ?? '')
    .split(/\s+/u)
    .filter(Boolean)
    .map((word) => `${Array.from(word)[0]}***`)
    .join(' ');
}

function csvLine(row: ExportRow): string {
  return [
    row.id,
    maskedName(row.full_name),
    maskedContact(row.email),
    maskedContact(row.phone),
    row.role,
    row.status,
    auditScopes(row.store_scopes).join(';'),
    auditScopes(row.warehouse_scopes).join(';'),
    row.created_at.toISOString(),
  ]
    .map(csvCell)
    .join(',');
}

/**
 * Exports the selected users the caller may manage. All rows come from one tenant-scoped read, so
 * each item's scope check and its CSV line use the same row. A replay (`cached`) re-reads only the
 * items that succeeded before and re-checks them against the caller's current scope: an item now
 * outside it fails and is left out of the CSV. Stored results never hold row data.
 */
export async function exportUsers(
  tx: Prisma.TransactionClient,
  actor: BulkActor,
  ids: string[],
  cached?: BulkActionResponseData
): Promise<{ results: BulkActionItemResult[]; csv: string }> {
  const targetIds = cached
    ? cached.results.filter((item) => item.status === BulkItemStatus.SUCCEEDED).map((i) => i.id)
    : ids;
  const rows = await tx.user.findMany({
    where: { merchant_id: actor.merchantId, id: { in: targetIds } },
    select: USER_EXPORT_SELECT,
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const outcomes = new Map<string, BulkActionItemResult>();
  const lines: string[] = [USER_EXPORT_HEADERS.join(',')];
  for (const id of targetIds) {
    const authorized = authorizeUser(actor, id, byId.get(id) ?? null);
    if ('failure' in authorized) {
      outcomes.set(id, authorized.failure);
      continue;
    }
    outcomes.set(id, { id, status: BulkItemStatus.SUCCEEDED });
    lines.push(csvLine(authorized.user));
  }
  const results = cached
    ? cached.results.map((item) => outcomes.get(item.id) ?? item)
    : ids.map((id) => outcomes.get(id) as BulkActionItemResult);
  return { results, csv: `${lines.join('\r\n')}\r\n` };
}

/** One audit row per delivered export, replays included; it names users by UUID only. */
export function auditUserExport(
  tx: Prisma.TransactionClient,
  actor: BulkActor,
  data: BulkActionResponseData,
  replay: boolean,
  clientIp: string,
  correlationId: string
) {
  return tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      action: 'USERS_BULK_EXPORTED',
      entity_type: 'BulkActionBatch',
      entity_id: data.batch_id,
      ip_address: clientIp || '127.0.0.1',
      new_value: {
        exported_user_ids: data.succeeded_ids,
        row_count: data.success_count,
        failure_count: data.failure_count,
        replay,
        correlation_id: auditCorrelationId(correlationId),
      },
    },
  });
}
