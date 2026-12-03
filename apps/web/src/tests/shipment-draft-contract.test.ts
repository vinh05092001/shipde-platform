import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { contractErrors } from '../../e2e/openapi-response';
import { draft, failure, versions } from '../../e2e/shipment-draft-fixtures';

// FEAT-SHP-01 Slice B (AC-SHP-01-09, D13 i): the browser journeys run on stubbed answers, so every
// stub shape they use must be an answer the OpenAPI contract allows; the live API is held to the
// same schemas by the A1/A2a supertests. The negative cases prove the check is not vacuous.
test('every stub shape the draft browser journeys serve matches the OpenAPI responses', () => {
  const cases: [string, ReturnType<typeof draft>][] = [
    ['getShipmentDraft', draft(3)],
    ['getShipmentDraft', draft(25, { status: 'CREATING' })],
    ['getShipmentDraft', draft(5, { note: 'Giao giờ hành chính', cod_vnd: 300000 })],
    ['getShipmentDraft', failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' })],
    ['getShipmentDraft', failure(503, 'SERVICE_UNAVAILABLE')],
    ['updateShipmentDraft', draft(4, { cod_vnd: 260000, fee_payer: 'SHOP' })],
    ['updateShipmentDraft', failure(409, 'VERSION_CONFLICT', { current_version: 5 })],
    ['updateShipmentDraft', failure(403, 'PERMISSION_DENIED')],
    ['updateShipmentDraft', failure(503, 'SERVICE_UNAVAILABLE')],
    [
      'updateShipmentDraft',
      failure(400, 'VALIDATION_ERROR', {
        fields: [{ field: 'cod_vnd', code: 'INVALID', message: 'x' }],
      }),
    ],
    ['listShipmentDraftVersions', versions(3)],
    ['listShipmentDraftVersions', versions(25, 25, 2)],
  ];
  for (const [operation, stub] of cases)
    assert.deepEqual(contractErrors(operation, stub.status, stub.json), [], operation);
});

test('the contract check rejects answers the API cannot give', () => {
  const ok = draft(3).json as { data: object; meta: object };
  const bad = (data: object) => ({ data: { ...ok.data, ...data }, meta: ok.meta });
  const errs = (op: string, status: number, body: unknown) => contractErrors(op, status, body);
  assert.ok(errs('getShipmentDraft', 200, bad({ created_at: '2026-12-03T02:15:00+99:00' })).length);
  assert.ok(errs('getShipmentDraft', 200, bad({ status: 'SENT' })).length);
  assert.ok(errs('getShipmentDraft', 200, bad({ id: 'not-a-uuid' })).length);
  assert.ok(errs('getShipmentDraft', 200, { data: ok.data }).length);
  assert.ok(errs('getShipmentDraft', 500, failure(500).json).length);
  assert.ok(
    errs('updateShipmentDraft', 409, failure(409, 'X', { current_version: 0 }).json).length
  );
  const list = versions(3).json as { data: object[]; meta: object };
  const meta = { ...list.meta, page_size: 0 };
  assert.ok(errs('listShipmentDraftVersions', 200, { ...list, meta }).length);
  const row = { ...list.data[0], cod_vnd: -1 };
  assert.ok(errs('listShipmentDraftVersions', 200, { ...list, data: [row] }).length);
});
