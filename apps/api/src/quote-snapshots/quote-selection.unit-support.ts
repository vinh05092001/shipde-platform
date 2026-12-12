import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { QuoteCaptureClient, QuoteCaptureOutcome } from './quote-capture-client';
import { QuoteSelectionAccess } from './quote-selection-access';
import { quoteSelectionInput } from './quote-selection-input';
import { QuoteSelectionService } from './quote-selection.service';
import { QuoteSnapshotsService } from './quote-snapshots.service';
import { REQUEST_BODY, RESPONSE_BODY, option } from './quote-snapshot.fixtures';

/** FEAT-QTE-03 A2 unit harness: real access, selection and snapshot services over in-memory rows. */
export const ids = {
  merchant: randomUUID(),
  order: randomUUID(),
  account: randomUUID(),
  actor: randomUUID(),
  warehouse: randomUUID(),
};
export const OPERATOR = ['shipment:quote_carrier', 'order:view_create', 'order:view'];
const CODES = { province_code: '01', district_code: '001', ward_code: '00001' };

export function body(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    carrier_account_id: ids.account,
    service_code: 'GHN_STANDARD',
    total_fee_vnd: 70400,
    origin: CODES,
    destination: { ...CODES, ward_code: '00002' },
    parcel: { weight_gram: 1200, declared_value_vnd: 250000 },
    cod_amount_vnd: 250000,
    ...overrides,
  };
}

/** A carrier answer received a second ago and valid for ten minutes, unless overridden. */
export function quoted(
  optionOverrides: Record<string, unknown> = {},
  exchange: Record<string, unknown> = {}
): QuoteCaptureOutcome {
  return {
    kind: 'QUOTED',
    exchange: {
      request_body: REQUEST_BODY,
      response_body: RESPONSE_BODY,
      adapter_version: 'ghn-adapter@1.4.0',
      received_at_ms: Date.now() - 1000,
      ...exchange,
    },
    option: option({
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      ...optionOverrides,
    }),
  };
}

export interface World {
  role: string;
  perms: string[];
  scopes: { store_scopes: string[]; warehouse_scopes: string[]; carrier_account_scopes: string[] };
  order: { branch_id: string | null; warehouse_id: string | null } | null;
  account: boolean;
}

export function harness(
  answer: (signal: AbortSignal) => Promise<QuoteCaptureOutcome>,
  world: Partial<World> = {},
  timeoutMs = 200
) {
  const w: World = {
    role: 'OWNER',
    perms: [...OPERATOR, 'pii:unmask'],
    scopes: { store_scopes: ['*'], warehouse_scopes: ['*'], carrier_account_scopes: ['*'] },
    order: { branch_id: null, warehouse_id: ids.warehouse },
    account: true,
    ...world,
  };
  const rows: Record<string, unknown>[] = [];
  const accountWheres: unknown[] = [];
  const calls: Array<{ account: string; service: string; request: unknown }> = [];
  const tx = {
    order: {
      findFirst: async ({ where }: { where: { id: string; merchant_id: string } }) =>
        where.id === ids.order && where.merchant_id === ids.merchant ? w.order : null,
    },
    user: { findFirst: async () => w.scopes },
    warehouse: { findMany: async () => [{ id: ids.warehouse, code: 'WH-A' }] },
    branch: { findMany: async () => [] },
    carrierAccount: {
      findFirst: async ({ where }: { where: { AND: Array<Record<string, unknown>> } }) => {
        accountWheres.push(where);
        if (!w.account || where.AND[0].id !== ids.account) return null;
        return {
          id: ids.account,
          merchant_id: ids.merchant,
          carrier_code: 'GHN',
          environment: 'TEST',
        };
      },
    },
    quoteSnapshot: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        rows.some((r) => r.id === where.id) ? { order: w.order } : null,
    },
  };
  const prisma = {
    extended: { $transaction: (run: (t: typeof tx) => unknown) => run(tx) },
    carrierAccount: { findFirst: async () => ({ carrier_code: 'GHN' }) },
    quoteSnapshot: {
      findFirst: async ({ where }: { where: { id: string } }) =>
        rows.find((r) => r.id === where.id) ?? null,
      findUnique: async ({
        where,
      }: {
        where: { merchant_id_capture_key: { capture_key: string } };
      }) => rows.find((r) => r.capture_key === where.merchant_id_capture_key.capture_key) ?? null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = { id: randomUUID(), captured_at: new Date(), ...data };
        rows.push(row);
        return row;
      },
    },
  };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: {
        userId: ids.actor,
        merchantId: ids.merchant,
        role: w.role,
        customRoleId: null,
      },
      permSet: new Set(w.perms),
    }),
  };
  const client: QuoteCaptureClient = {
    capture: (account, request, service, signal) => {
      calls.push({ account: account.id, service, request });
      return answer(signal);
    },
  };
  const db = prisma as unknown as PrismaService;
  const snapshots = new QuoteSnapshotsService(db);
  const access = new QuoteSelectionAccess(db, rbac as unknown as RbacService);
  const service = new QuoteSelectionService(access, snapshots, client, timeoutMs);
  const actor = { userId: ids.actor, merchantId: ids.merchant };
  const select = (key = 'pick-0001', b = body()) =>
    service.select(actor, ids.order, quoteSelectionInput(b, key), randomUUID());
  return { service, select, actor, rows, calls, accountWheres };
}

/** The canonical error a promise rejected with: status, code and field names only. */
export async function failure(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as { getStatus(): number; getResponse(): { error: Record<string, unknown> } };
    const payload = e.getResponse().error;
    const fields = (payload.fields as Array<{ field: string }> | undefined)?.map((f) => f.field);
    return { status: e.getStatus(), code: payload.code, fields, retryable: payload.retryable };
  }
  throw new Error('expected a rejection');
}
