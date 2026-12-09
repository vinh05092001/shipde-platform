import { ID } from './shipment-draft-fixtures';
import type { Stub } from './shipment-draft-fixtures';

// FEAT-SHP-02 Slice B: stubbed answers of createShipmentFromDraft and the carrier account options list. The
// browser spec checks every create answer it serves against the OpenAPI response schema, and
// shipment-create-api.test.ts checks the command builder.
export const ACCOUNT = '22222222-3333-4444-8555-666666666666';
export const OBSERVER = '33333333-4444-4555-8666-777777777777';
const COMMAND = '44444444-5555-4666-8777-888888888888';
const at = '2026-12-04T03:00:00.000Z';

const account = (id: string, alias: string, permission_profile: string) => ({
  id,
  carrier_code: 'GHN',
  alias,
  environment: 'sandbox',
  permission_profile,
  status: 'ACTIVE',
  warehouse_id: null,
});

/** GET /api/v1/carrier-accounts/options: the safe picker read the create screens use. */
export const isAccountOptions = (url: URL) =>
  url.pathname === '/api/v1/carrier-accounts/options' && url.search === '?page=1&page_size=200';

export const accounts = (): Stub => ({
  status: 200,
  json: {
    data: [account(ACCOUNT, 'GHN chính', 'ACTION'), account(OBSERVER, 'GHN xem', 'OBSERVE')],
    meta: { correlation_id: 'corr-accounts', page: 1, page_size: 200 },
  },
});

const NEXT = {
  CREATED: null,
  CREATE_FAILED: 'CREATE_NEW_DRAFT',
  CREATING: 'WAIT_FOR_RESULT',
  CREATE_OUTCOME_UNKNOWN: 'REMOTE_RECONCILIATION',
} as const;

export const command = (
  status: keyof typeof NEXT,
  version: number,
  extra: Record<string, unknown> = {}
): Stub => ({
  status: 200,
  json: {
    data: {
      command_id: COMMAND,
      draft_id: ID,
      draft_version: version,
      carrier_account_id: ACCOUNT,
      client_reference: `SD${COMMAND.replace(/-/g, '').toUpperCase()}`,
      status,
      attempt: 1,
      waybill_code: status === 'CREATED' ? 'GHN123ABC' : null,
      shipment_id: status === 'CREATED' ? COMMAND : null,
      failure_code: status === 'CREATE_FAILED' ? 'CARRIER_REJECTED' : null,
      next_action: NEXT[status],
      created_at: at,
      updated_at: at,
      ...extra,
    },
    meta: { correlation_id: `corr-create-${status.toLowerCase()}` },
  },
});
