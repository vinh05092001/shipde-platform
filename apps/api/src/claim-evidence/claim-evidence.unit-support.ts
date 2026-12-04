import assert from 'node:assert/strict';
import { CanonicalApiException } from '../auth/auth.service';
import { ClaimEvidenceService } from './claim-evidence.service';

export const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
export const OTHER = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
export const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
export const CLAIM = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
export const SHIPMENT = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
export const WH_A = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
export const WH_B = '2e2e2e2e-2e2e-4e2e-8e2e-2e2e2e2e2e2e';
export const NOW = new Date('2026-12-03T10:00:00Z');
export const at = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000);
export const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Row = Record<string, unknown>;
export type Where = Record<string, unknown>;

/** Evaluates the Prisma where shapes the service builds against one in-memory row. */
export function holds(row: Row, where: Where): boolean {
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'AND') return (cond as Where[]).every((c) => holds(row, c));
    if (key === 'OR') return (cond as Where[]).some((c) => holds(row, c));
    if (key === 'NOT') return !holds(row, cond as Where);
    const value = row[key];
    if (cond === null || typeof cond !== 'object') return value === cond;
    const c = cond as Where;
    if ('in' in c) return (c.in as unknown[]).includes(value);
    if ('equals' in c)
      return c.mode === 'insensitive'
        ? String(value).toLowerCase() === String(c.equals).toLowerCase()
        : value === c.equals;
    if ('gt' in c) return value instanceof Date && value > (c.gt as Date);
    if ('lte' in c) return value instanceof Date && value <= (c.lte as Date);
    if ('gte' in c) return value instanceof Date && value >= (c.gte as Date);
    return value !== null && typeof value === 'object' && holds(value as Row, c);
  });
}

export type Stored = {
  /** Where the claim's shipment is stored (a warehouse id or code). */
  shipmentWh?: string;
  shipmentShop?: string;
  claimWh?: string | null;
  discrepancy?: Row;
  returns?: Row[];
  attachments?: Row[];
  statementRows?: Row[];
  /** A2: stored claim policy versions (any shop) and the claim's type, creation and carrier. */
  policies?: Row[];
  claimType?: string;
  claimCreatedAt?: Date;
  carrier?: string;
};

/** One shop: an ACCOUNTANT granted WH_A only (or a custom role); `wheres` logs each tenant read. */
export function fixture(
  stored: Stored = {},
  permissions = ['claim:verify_submit'],
  custom_role_id: string | null = null
) {
  const wheres: Record<string, Where[]> = {};
  const log = (model: string, where: Where) => (wheres[model] ??= []).push(where);
  const userRow = {
    role: 'ACCOUNTANT',
    custom_role_id,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const shopRows = [
    { id: WH_A, code: 'HN-01', merchant_id: SHOP },
    { id: WH_B, code: 'HCM-01', merchant_id: SHOP },
  ];
  const claim = {
    id: CLAIM,
    merchant_id: SHOP,
    shipment_id: SHIPMENT,
    claim_type: stored.claimType ?? 'DAMAGED',
    status: 'DRAFT',
    created_at: stored.claimCreatedAt ?? NOW,
    discrepancy_id: stored.discrepancy ? stored.discrepancy.id : null,
    branch_id: null,
    warehouse_id: stored.claimWh ?? null,
    shipment: {
      id: SHIPMENT,
      merchant_id: stored.shipmentShop ?? SHOP,
      branch_id: null,
      warehouse_id: stored.shipmentWh ?? 'HN-01',
      carrier_code: stored.carrier ?? 'GHN',
    },
  };
  const first =
    (model: string, rows: Row[]) =>
    async ({ where }: { where: Where }) => {
      log(model, where);
      return rows.find((r) => holds(r, where)) ?? null;
    };
  const many =
    (model: string, rows: Row[]) =>
    async ({ where, take }: { where: Where; take?: number }) => {
      log(model, where);
      return rows.filter((r) => holds(r, where)).slice(0, take);
    };
  const tx = {
    deviceSession: {
      findFirst: first('deviceSession', [
        {
          id: 's1',
          user_id: USER,
          merchant_id: SHOP,
          status: 'ACTIVE',
          expires_at: new Date(Date.now() + 86_400_000),
          last_active_at: new Date(),
        },
      ]),
    },
    user: {
      findUnique: async () => ({ ...userRow, merchant_id: SHOP }),
      findFirst: first('user', [{ ...userRow, id: USER, merchant_id: SHOP }]),
    },
    role: {
      findFirst: async ({ where }: { where: Where }) => {
        log('role', where);
        return { permissions: permissions.map((code) => ({ permission: { code } })) };
      },
    },
    warehouse: { findMany: many('warehouse', shopRows) },
    branch: { findMany: many('branch', []) },
    claim: { findFirst: first('claim', [claim]) },
    returnRecord: {
      findFirst: first('returnRecord', stored.returns ?? []),
      count: async ({ where }: { where: Where }) =>
        (stored.returns ?? []).filter((r) => holds(r, where)).length,
    },
    attachment: { findMany: many('attachment', stored.attachments ?? []) },
    discrepancy: {
      findFirst: first('discrepancy', stored.discrepancy ? [stored.discrepancy] : []),
    },
    shipmentEvent: {
      findMany: many('shipmentEvent', [
        {
          id: uuid(9),
          occurred_at: at(3),
          shipment_id: SHIPMENT,
          shipment: { merchant_id: SHOP },
          normalized_status: 'DELIVERED',
        },
      ]),
    },
    statementRow: { findMany: many('statementRow', stored.statementRows ?? []) },
    claimPolicyVersion: { findMany: many('claimPolicyVersion', stored.policies ?? []) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const service = new ClaimEvidenceService(db as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, wheres };
}

/** A shop return for the claim's shipment, stored at `wh`. */
export const returnRow = (
  id: string,
  tracking_code: string,
  photos = 0,
  wh: string | null = null
) => ({
  id,
  merchant_id: SHOP,
  shipment_id: SHIPMENT,
  tracking_code,
  return_warehouse_id: wh,
  received_at: at(6),
  created_at: at(7),
  evidence_urls: Array.from({ length: photos }, () => 'k'),
});

/** An active RETURN upload for `entity_id`, stored at `wh`. */
export const upload = (id: string, entity_id: string, hours: number, wh: string | null = null) => ({
  id,
  merchant_id: SHOP,
  entity_type: 'RETURN',
  entity_id,
  status: 'ACTIVE',
  deleted_at: null,
  expires_at: null,
  created_at: at(hours),
  branch_id: null,
  warehouse_id: wh,
});

/** A statement row; its statement belongs to the shop and is stored at `wh`. */
export const statementRow = (
  id: string,
  matched: string | null,
  hours: number,
  wh: string | null
) => ({
  id,
  matched_shipment_id: matched,
  statement: { merchant_id: SHOP, created_at: at(hours), branch_id: null, warehouse_id: wh },
});

/** A claim policy version of `shop` for GHN DAMAGED; dates are local days (YYYY-MM-DD). */
export const policyRow = (
  id: string,
  evidence_requirements: string[],
  effective_from: string,
  effective_to: string | null = null,
  extra: Row = {}
) => ({
  id,
  merchant_id: SHOP,
  carrier_code: 'GHN',
  claim_category: 'DAMAGED',
  version: 1,
  status: 'APPROVED',
  evidence_requirements,
  effective_from: new Date(`${effective_from}T00:00:00Z`),
  effective_to: effective_to ? new Date(`${effective_to}T00:00:00Z`) : null,
  ...extra,
});

export async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}
