// FEAT-SHP-01 Slice B: stubbed answers of getShipmentDraft, updateShipmentDraft and
// listShipmentDraftVersions. The browser spec checks every answer it serves against the OpenAPI
// response schema (openapi-response.ts), and shipment-draft-contract.test.ts checks these builders.
export const ORIGIN = 'http://shipment-draft.test';
export const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
export const USER = '11111111-2222-4333-8444-555555555555';
export const content = {
  weight_gram: 500,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 300000,
  cod_vnd: 250000,
  fee_payer: 'RECIPIENT',
  note: null,
};
const at = '2026-12-03T02:15:00.000Z';

export interface Stub {
  status: number;
  json: unknown;
}

export const draft = (version: number, extra: object = {}): Stub => ({
  status: 200,
  json: {
    data: {
      id: ID,
      source_order_id: USER,
      status: 'DRAFT',
      version,
      ...content,
      created_by: USER,
      created_at: at,
      updated_by: USER,
      updated_at: at,
      ...extra,
    },
    meta: { correlation_id: `corr-draft-${version}` },
  },
});

export const versions = (current: number, total = current, page = 1): Stub => ({
  status: 200,
  json: {
    data: Array.from({ length: Math.min(20, total - (page - 1) * 20) }, (_, i) => ({
      version: current - (page - 1) * 20 - i,
      ...content,
      created_by: USER,
      created_at: at,
    })),
    meta: { correlation_id: 'corr-v', page, page_size: 20, total, current_version: current },
  },
});

export const failure = (status: number, code = 'X', extra: object = {}): Stub => ({
  status,
  json: {
    error: { code, message: 'backend diagnostic secret', retryable: status >= 500, ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});
