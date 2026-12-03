import type { Prisma } from '@prisma/client';
import { BulkItemStatus, type BulkActionItemResult } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { enforceScopePrivilegeCeiling, validateScopeArray } from '../users/users.service';
import { authorizeUser, type BulkActor } from './bulk-user.executor';
import { auditCorrelationId } from '../audit/audit-correlation';

export type ScopeParams = { store_scopes?: string[]; warehouse_scopes?: string[] };
type FieldError = { field: string; code: string; message: string };
const SCOPE_FIELDS = ['store_scopes', 'warehouse_scopes'] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Validates params for assign_scopes (FEAT-COM-03 A2). Each supplied list replaces the user's
 * list, uses the single-user element rules and must be nonempty: an empty list would leave the
 * user outside every bulk caller's scope, so removing all access stays a single-user change.
 */
export function validateScopeParams(params: unknown, errors: FieldError[]): ScopeParams {
  const raw =
    params && typeof params === 'object' && !Array.isArray(params)
      ? (params as Record<string, unknown>)
      : {};
  const result: ScopeParams = {};
  for (const name of SCOPE_FIELDS) {
    if (!Object.hasOwn(raw, name) || raw[name] === undefined) continue;
    const field = `params.${name}`;
    try {
      if (raw[name] === null) throw new TypeError(name);
      validateScopeArray(raw[name], name);
    } catch (err) {
      const detail = err instanceof CanonicalApiException ? err.fields?.[0] : undefined;
      errors.push({
        field: detail ? `params.${detail.field}` : field,
        code: detail?.code ?? 'INVALID_TYPE',
        message: detail?.message ?? `${field} phải là một mảng chuỗi`,
      });
      continue;
    }
    const scopes = [...new Set(raw[name] as string[])];
    if (scopes.length === 0) {
      errors.push({ field, code: 'EMPTY_SCOPE_LIST', message: `${field} không được để trống` });
      continue;
    }
    result[name] = scopes;
  }
  if (!result.store_scopes && !result.warehouse_scopes && errors.length === 0) {
    errors.push({
      field: 'params',
      code: 'REQUIRED',
      message: 'Cần cung cấp params.store_scopes hoặc params.warehouse_scopes',
    });
  }
  return result;
}

function failed(id: string, code: string, message: string): BulkActionItemResult {
  return { id, status: BulkItemStatus.FAILED, error: { code, message } };
}

/** Audit and export keep UUID and wildcard grants only; other scope names are opaque and redacted. */
export function auditScopes(scopes: string[]) {
  return scopes.map((scope) => (scope === '*' || UUID.test(scope) ? scope : '[REDACTED]'));
}

const sameScopes = (a: string[], b: string[]) =>
  a.length === b.length && a.every((scope, i) => scope === b[i]);

/**
 * Replaces one user's store and/or warehouse scopes inside the caller's ceiling (BR-COM03-07,
 * BR-SCOPE-03). The caller's grants were re-read after its row lock; the target row is locked
 * before its role and scopes are read, so neither side can change between check and write.
 */
export async function executeScopeItem(
  tx: Prisma.TransactionClient,
  actor: BulkActor,
  id: string,
  params: ScopeParams,
  clientIp: string,
  correlationId: string
): Promise<BulkActionItemResult> {
  const where = { id, merchant_id: actor.merchantId };
  await tx.$queryRaw`SELECT id FROM users WHERE id = ${id}::uuid AND merchant_id = ${actor.merchantId}::uuid FOR UPDATE`;
  const user = await tx.user.findFirst({
    where,
    select: { id: true, role: true, store_scopes: true, warehouse_scopes: true },
  });
  const authorized = authorizeUser(actor, id, user);
  if ('failure' in authorized) return authorized.failure;
  const target = authorized.user;
  if (target.role === 'OWNER' && actor.grants?.role !== 'OWNER') {
    return failed(
      id,
      'FORBIDDEN',
      'Vượt quá hạn mức phân quyền: Bạn không có quyền thay đổi tài khoản của Chủ cửa hàng'
    );
  }
  try {
    enforceScopePrivilegeCeiling(params, {
      role: actor.grants?.role,
      store_scopes: actor.grants?.store_scopes ?? [],
      warehouse_scopes: actor.grants?.warehouse_scopes ?? [],
      carrier_account_scopes: [],
    });
  } catch (err) {
    if (!(err instanceof CanonicalApiException)) throw err;
    return failed(id, err.code, err.message);
  }

  const next = {
    store_scopes: params.store_scopes ?? target.store_scopes,
    warehouse_scopes: params.warehouse_scopes ?? target.warehouse_scopes,
  };
  const data = { id, ...next };
  if (
    sameScopes(next.store_scopes, target.store_scopes) &&
    sameScopes(next.warehouse_scopes, target.warehouse_scopes)
  ) {
    return { id, status: BulkItemStatus.SUCCEEDED, data: { ...data, note: 'UNCHANGED' } };
  }
  await tx.user.update({ where, data: next });
  await tx.auditLog.create({
    data: {
      merchant_id: actor.merchantId,
      user_id: actor.userId,
      action: 'USER_SCOPE_UPDATED',
      entity_type: 'User',
      entity_id: id,
      ip_address: clientIp || '127.0.0.1',
      old_value: {
        store_scopes: auditScopes(target.store_scopes),
        warehouse_scopes: auditScopes(target.warehouse_scopes),
      },
      new_value: {
        store_scopes: auditScopes(next.store_scopes),
        warehouse_scopes: auditScopes(next.warehouse_scopes),
        correlation_id: auditCorrelationId(correlationId),
      },
    },
  });
  return { id, status: BulkItemStatus.SUCCEEDED, data };
}
