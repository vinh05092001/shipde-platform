import type { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { isDeadlockOrSerializationError } from '../rbac/rbac.service';
import type { PrismaService } from '../prisma/prisma.service';

/** Read an order (matrix "V"). Finance roles hold only this one. */
export const ORDER_VIEW = 'order:view';
/** Create an order (matrix "A"/"S"); roles holding it also hold ORDER_VIEW. */
export const ORDER_CREATE = 'order:view_create';
/** The tenant-wide grant FEAT-COM-01 search already uses. It widens reads only, never writes. */
const TENANT_WIDE = 'search:tenant_wide';

/** One scope dimension: `all`, or the ids of the shop rows the grants resolve to. */
export type ScopeGrant = { all: boolean; ids: string[] };
export type OrderScopes = { tenantWide: boolean; branches: ScopeGrant; warehouses: ScopeGrant };
/** An order's origin as resolved row ids; null when absent, `UNRESOLVED` when no shop row matches. */
export type OrderOrigin = { branch_id: string | null; warehouse_id: string | null };
type ScopeReader = Pick<Prisma.TransactionClient, 'user' | 'warehouse' | 'branch'>;
type Row = { id: string; code: string };
type Kind = 'warehouse' | 'branch';

const UUID = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/;
const NONE: ScopeGrant = { all: false, ids: [] };
const ALL: ScopeGrant = { all: true, ids: [] };
const UNRESOLVED = '';
const SNAPSHOT_ATTEMPTS = 3;

/**
 * Runs one scope decision in a single repeatable-read snapshot. Grants and the order's stored origin
 * name shop rows by code, so both must resolve together: under read committed a rename between the two
 * reads could map an out-of-scope order onto a granted row. The actor row lock still runs first; a
 * concurrent change to a locked row aborts the snapshot instead of being read stale, and the whole
 * decision is retried. After the last attempt the error reaches the filter as a retryable 500, unless
 * the caller passes `exhausted`: then a deadlock or serialization failure (40P01, 40001, P2034) on the
 * last attempt throws what it returns instead. Order create and validate, which read the address
 * reference in the snapshot, pass the retryable 503 (FEAT-ADR-01 D12.8); other errors are untouched.
 */
export async function inScopeSnapshot<T>(
  db: PrismaService,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
  exhausted?: () => Error
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return (await db.extended.$transaction(run, { isolationLevel: 'RepeatableRead' })) as T;
    } catch (err) {
      const aborted =
        !(err instanceof CanonicalApiException) && isDeadlockOrSerializationError(err);
      if (!aborted) throw err;
      if (attempt >= SNAPSHOT_ATTEMPTS) throw exhausted ? exhausted() : err;
    }
  }
}

/**
 * FEAT-WH-01 and FEAT-RBAC-02 grants name a warehouse or branch by id or by code, and an order may
 * store either form. Each reference resolves to one shop row: a canonical UUID to the row with that
 * id, otherwise (or when no such row exists) to the row whose code equals it exactly. Scope is then
 * decided on row ids only, so a code that looks like another row's id never reaches that row.
 */
async function resolveRows(db: ScopeReader, kind: Kind, merchant_id: string, refs: string[]) {
  const ids = refs.filter((ref) => UUID.test(ref));
  const where = {
    merchant_id,
    OR: [...(ids.length ? [{ id: { in: ids } }] : []), { code: { in: refs } }],
  };
  const select = { id: true, code: true };
  const take = refs.length * 2;
  const rows: Row[] =
    kind === 'warehouse'
      ? await db.warehouse.findMany({ where, select, take })
      : await db.branch.findMany({ where, select, take });
  return (ref: string) =>
    ((UUID.test(ref) && rows.find((row) => row.id === ref)) || rows.find((row) => row.code === ref))
      ?.id;
}

async function granted(db: ScopeReader, kind: Kind, merchant_id: string, grants: string[]) {
  if (grants.includes('*')) return ALL;
  if (grants.length === 0) return NONE;
  const resolve = await resolveRows(db, kind, merchant_id, grants);
  const ids = grants.map(resolve).filter((id): id is string => id !== undefined);
  return { all: false, ids: [...new Set(ids)] };
}

async function resolveRef(db: ScopeReader, kind: Kind, merchant_id: string, ref: string | null) {
  if (ref === null) return null;
  return (await resolveRows(db, kind, merchant_id, [ref]))(ref) ?? UNRESOLVED;
}

/** Resolves the warehouse and branch an order stores (an id or a code) to rows of this shop. */
export async function orderOrigin(
  db: ScopeReader,
  merchant_id: string,
  row: OrderOrigin
): Promise<OrderOrigin> {
  return {
    branch_id: await resolveRef(db, 'branch', merchant_id, row.branch_id),
    warehouse_id: await resolveRef(db, 'warehouse', merchant_id, row.warehouse_id),
  };
}

/**
 * FEAT-DASH-01: resolves many stored origins with one read per dimension, by the same rule as
 * `orderOrigin`: a reference no shop row matches stays unresolved, which only a wildcard grant on
 * that dimension allows (`allows`), exactly as for a single order read.
 */
export async function orderOrigins(
  db: ScopeReader,
  merchant_id: string,
  rows: OrderOrigin[]
): Promise<OrderOrigin[]> {
  const distinct = (key: keyof OrderOrigin) => [
    ...new Set(rows.map((row) => row[key]).filter((ref): ref is string => ref !== null)),
  ];
  const resolver = async (kind: Kind, refs: string[]) =>
    refs.length ? await resolveRows(db, kind, merchant_id, refs) : () => undefined;
  const branch = await resolver('branch', distinct('branch_id'));
  const warehouse = await resolver('warehouse', distinct('warehouse_id'));
  return rows.map((row) => ({
    branch_id: row.branch_id === null ? null : (branch(row.branch_id) ?? UNRESOLVED),
    warehouse_id: row.warehouse_id === null ? null : (warehouse(row.warehouse_id) ?? UNRESOLVED),
  }));
}

/**
 * Reads the actor's FEAT-RBAC-02 scopes inside the shop. The system Owner is unscoped, as for carrier
 * accounts; every other user has exactly their grants. A missing user has no scope at all.
 */
export async function orderScopes(
  db: ScopeReader,
  actor: ActorContext,
  permissions: Set<string>
): Promise<OrderScopes> {
  const merchant_id = actor.merchantId;
  const user =
    merchant_id &&
    (await db.user.findFirst({
      where: { id: actor.userId, merchant_id },
      select: { store_scopes: true, warehouse_scopes: true },
    }));
  if (!merchant_id || !user) return { tenantWide: false, branches: NONE, warehouses: NONE };
  if (actor.role === 'OWNER' && !actor.customRoleId)
    return { tenantWide: true, branches: ALL, warehouses: ALL };
  return {
    tenantWide: permissions.has(TENANT_WIDE),
    branches: await granted(db, 'branch', merchant_id, user.store_scopes),
    warehouses: await granted(db, 'warehouse', merchant_id, user.warehouse_scopes),
  };
}

function allows(grant: ScopeGrant, rowId: string | null) {
  return rowId === null || grant.all || (rowId !== UNRESOLVED && grant.ids.includes(rowId));
}

/**
 * Read rule, as in search: every dimension present on the order must be granted, and an order with
 * neither a branch nor a warehouse is visible only to tenant-wide readers. Empty scope denies.
 * `origin` holds resolved row ids (`orderOrigin`), never raw grant or order values.
 */
export function orderInScope(scopes: OrderScopes, origin: OrderOrigin) {
  if (scopes.tenantWide) return true;
  if (origin.branch_id === null && origin.warehouse_id === null) return false;
  return (
    allows(scopes.branches, origin.branch_id) && allows(scopes.warehouses, origin.warehouse_id)
  );
}

/** Write rule: only warehouse (and branch) grants count; tenant-wide search never grants a write. */
export function orderWritable(
  scopes: OrderScopes,
  origin: { branch_id: string | null; warehouse_id: string }
) {
  return orderInScope({ ...scopes, tenantWide: false }, origin);
}
