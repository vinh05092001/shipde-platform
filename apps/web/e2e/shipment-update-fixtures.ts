import { ID, type Stub } from './shipment-draft-fixtures';

// FEAT-SHP-05 Slice B: stubbed updateCreatedShipment answers. The browser spec checks every answer
// it serves against the OpenAPI response schema, and shipment-update-api.test.ts checks the builder.
const COMMAND = '55555555-6666-4777-8888-999999999999';
const at = '2026-12-04T05:00:00.000Z';

export const update = (
  status: 'UPDATING' | 'UPDATED' | 'UPDATE_FAILED' | 'UPDATE_OUTCOME_UNKNOWN',
  base: number,
  extra: object = {}
): Stub => ({
  status: 200,
  json: {
    data: {
      command_id: COMMAND,
      draft_id: ID,
      base_version: base,
      new_version: base + 1,
      status,
      changed_fields: ['note'],
      price_affecting: false,
      requote_status: 'NOT_NEEDED',
      fee_vnd: null,
      failure_code: status === 'UPDATE_FAILED' ? 'CARRIER_REJECTED' : null,
      next_action:
        status === 'UPDATING'
          ? 'WAIT_FOR_RESULT'
          : status === 'UPDATE_OUTCOME_UNKNOWN'
            ? 'REMOTE_RECONCILIATION'
            : null,
      created_at: at,
      updated_at: at,
      ...extra,
    },
    meta: { correlation_id: `corr-update-${base}` },
  },
});

/** An applied weight change with the carrier's recomputed fee, or without one (REQUOTE). */
export const weighed = (base: number, fee: number | null): Stub =>
  update('UPDATED', base, {
    changed_fields: ['weight_gram'],
    price_affecting: true,
    requote_status: fee === null ? 'REQUOTE_REQUIRED' : 'REQUOTED',
    fee_vnd: fee,
    next_action: fee === null ? 'REQUOTE' : null,
  });
