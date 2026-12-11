import assert from 'node:assert/strict';
import { CanonicalApiException } from '../auth/auth.service';
import { UnconfirmedLabelGateway, type CarrierLabelGateway } from './label-carrier-gateway';
import { LabelService } from './label.service';
import type { LabelShipmentRow } from './label-view';

/** Shared fixture of the FEAT-LBL-01 label read unit specs (A1 and A2). */
export const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
export const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
export const SHIPMENT = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
export const ORDER = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
export const WH_A = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
export const WH_B = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
export const ACCOUNT = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
export const NOW = new Date('2026-12-03T10:00:00Z');

export const shipmentRow: LabelShipmentRow = {
  id: SHIPMENT,
  order_id: ORDER,
  order_code: 'DH-001',
  carrier_code: 'GHN',
  tracking_code: 'GHN123ABC',
  current_status: 'PICKING',
  declared_weight_g: 500,
  cod_amount: 250000n,
  created_at: new Date('2026-12-03T08:00:00Z'),
};
export const orderRow = {
  recipient_name: 'Nguyễn Văn A',
  recipient_phone: '0912345678',
  recipient_address: '12 Lê Lợi',
  recipient_ward: 'Bến Nghé',
  recipient_district: 'Quận 1',
  recipient_province: 'Hồ Chí Minh',
};
export const senderRow = {
  name: 'Kho Hà Nội',
  contact_name: 'Chị B',
  contact_phone: '0987654321',
  address_line: '1 Phố Huế',
  ward: null,
  district: 'Hai Bà Trưng',
  city: 'Hà Nội',
};

export type Opts = {
  wh?: string | null;
  status?: string;
  trackingCode?: string;
  event?: string;
  permissions?: string[];
  sender?: boolean;
  /** A2: the carrier label port and the LABEL capability decision (D10). */
  gateway?: CarrierLabelGateway;
  allowed?: boolean;
  /** A2: the shipment's carrier account environment; null for an account without one. */
  environment?: string | null;
  /** FEAT-LBL-03: recorded voids of the shipment's waybills. */
  voids?: Array<{ carrier_code: string; tracking_code: string; reason: string }>;
  /** The shipment's carrier; GHN unless a spec reads another carrier's label. */
  carrier?: string;
  createCommandId?: string;
};

/** A one-shop database: a WAREHOUSE user granted WH_A, one shipment stored at `wh`. */
export function fixture(opts: Opts = {}) {
  const wh = opts.wh === undefined ? WH_A : opts.wh;
  const permissions = opts.permissions ?? ['shipment:print_handover'];
  const audits: Array<{ data: { entity_id: string; new_value: unknown } }> = [];
  const reads: string[] = [];
  const userRow = {
    role: 'WAREHOUSE',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  const userLookup = async ({ where }: { where: { merchant_id?: string } }) =>
    where.merchant_id === SHOP ? userRow : null;
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({
    where,
  }: {
    where: { OR: Array<{ id?: { in: string[] }; code?: { in: string[] } }> };
  }) =>
    rows.filter((row) =>
      where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const tx = {
    deviceSession: { findFirst: async () => ({ id: 's1' }) },
    user: { findUnique: userLookup, findFirst: userLookup },
    warehouse: {
      findMany,
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push('warehouse');
        return opts.sender !== false && where.id === WH_A && where.merchant_id === SHOP
          ? senderRow
          : null;
      },
    },
    branch: { findMany },
    shipment: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === SHIPMENT && where.merchant_id === SHOP
          ? {
              ...shipmentRow,
              carrier_code: opts.carrier ?? shipmentRow.carrier_code,
              tracking_code: opts.trackingCode ?? shipmentRow.tracking_code,
              current_status: opts.status ?? 'PICKING',
              carrier_account_id: ACCOUNT,
              branch_id: null,
              warehouse_id: wh,
            }
          : null,
    },
    shipmentEvent: {
      findFirst: async ({ where }: { where: { shipment_id: string } }) =>
        opts.event && where.shipment_id === SHIPMENT
          ? {
              id: 'e1',
              raw_status: 'x',
              normalized_status: opts.event,
              occurred_at: NOW,
              received_at: NOW,
              source: 'WEBHOOK',
            }
          : null,
    },
    shipmentLabelVoid: {
      findMany: async ({ where }: { where: { merchant_id: string; shipment_id: string } }) =>
        where.merchant_id === SHOP && where.shipment_id === SHIPMENT ? (opts.voids ?? []) : [],
    },
    order: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push('order');
        return where.id === ORDER && where.merchant_id === SHOP ? orderRow : null;
      },
    },
    carrierAccount: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) => {
        reads.push('account');
        return where.id === ACCOUNT && where.merchant_id === SHOP
          ? { environment: opts.environment === undefined ? 'production' : opts.environment }
          : null;
      },
    },
    shipmentCreateCommand: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        reads.push('create-command');
        assert.deepEqual(where, {
          merchant_id: SHOP,
          carrier_account_id: ACCOUNT,
          shipment_id: SHIPMENT,
          waybill_code: opts.trackingCode ?? shipmentRow.tracking_code,
          status: 'CREATED',
        });
        return opts.createCommandId ? { id: opts.createCommandId } : null;
      },
    },
    $queryRaw: async () => {
      reads.push('snapshot-end');
      return [{ now: NOW }];
    },
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
    auditLog: { create: async (args: never) => void audits.push(args) },
  };
  const rbac = { getActorPermissions: async () => permissions };
  const checks: Array<{ merchant_id: string; account_id: string; capability: string }> = [];
  const registry = {
    check: async (_tx: unknown, input: (typeof checks)[number]) => {
      checks.push(input);
      reads.push('capability');
      return opts.allowed ? { allowed: true } : { allowed: false, outcome: 'UNSUPPORTED' };
    },
  };
  const service = new LabelService(
    db as never,
    rbac as never,
    registry as never,
    opts.gateway ?? new UnconfirmedLabelGateway()
  );
  const actor = { userId: USER, merchantId: SHOP, role: 'WAREHOUSE', sessionId: 's1' };
  return { service, actor, audits, reads, checks };
}

export async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: { code: string; fields?: unknown[] } };
    return { status: err.getStatus(), code: body.error.code, fields: body.error.fields };
  }
  return { status: 200 };
}
