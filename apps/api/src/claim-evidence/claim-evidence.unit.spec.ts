import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBodyParsers } from '../body-parsers';
import { hasBody, rewriteEvidencePath } from './claim-evidence-guards';
import { checklistView, type EvidenceRows } from './claim-evidence-view';

const CLAIM = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const SHIPMENT = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const NOW = new Date('2026-12-03T10:00:00Z');
const at = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const claimRow = {
  id: CLAIM,
  shipment_id: SHIPMENT,
  claim_type: 'DAMAGED',
  status: 'DRAFT' as const,
};
const none: EvidenceRows = {
  returnRecord: null,
  attachments: [],
  deliveredEvents: [],
  statementRows: [],
};

test('AC-CLM-02-01 the checklist lists the seven codes in policy order and maps each source', () => {
  const view = checklistView(claimRow, {
    returnRecord: { id: uuid(1), photos: 2, recorded_at: at(5) },
    attachments: [{ id: uuid(2), created_at: at(1) }],
    deliveredEvents: [{ id: uuid(3), occurred_at: at(40) }],
    statementRows: [{ id: uuid(4), recorded_at: at(2) }],
  });
  assert.deepEqual(
    view.items.map((i) => [i.code, i.available]),
    [
      ['PACKING_PHOTO', false],
      ['PACKING_VIDEO', false],
      ['INVOICE', false],
      ['DELIVERY_PROOF', true],
      ['RETURN_RECEIPT_PHOTO', true],
      ['CARRIER_STATEMENT', true],
      ['CORRESPONDENCE', false],
    ]
  );
  assert.equal(view.available_count, 3);
  assert.deepEqual(view.items[4].sources, [
    { kind: 'RETURN_ATTACHMENT', ref_id: uuid(2), recorded_at: at(1).toISOString() },
    { kind: 'RETURN_RECORD', ref_id: uuid(1), recorded_at: at(5).toISOString() },
  ]);
  assert.equal(view.items[3].sources[0].kind, 'TRACKING_EVENT');
  assert.equal(view.items[5].sources[0].kind, 'CARRIER_STATEMENT_ROW');
  assert.equal(view.claim_status, 'DRAFT');
});

test('AC-CLM-02-02 nothing stored, or a return record without photos, is never available', () => {
  for (const rows of [
    none,
    { ...none, returnRecord: { id: uuid(1), photos: 0, recorded_at: at(1) } },
  ]) {
    const view = checklistView(claimRow, rows);
    assert.equal(view.available_count, 0);
    for (const item of view.items) {
      assert.equal(item.available, false);
      assert.deepEqual(item.sources, []);
      assert.equal(item.truncated, false);
    }
  }
});

test('AC-CLM-02-03 at most 20 sources per code, newest first, and the cut is reported', () => {
  const attachments = Array.from({ length: 21 }, (_, n) => ({ id: uuid(n), created_at: at(n) }));
  const item = checklistView(claimRow, { ...none, attachments }).items[4];
  assert.equal(item.sources.length, 20);
  assert.equal(item.truncated, true);
  assert.equal(item.sources[0].ref_id, uuid(0));
  assert.equal(item.sources[19].ref_id, uuid(19));
});

test('AC-CLM-02-06 an undecodable id is rewritten before the routes and a GET body is refused', () => {
  const chain: unknown[][] = [];
  applyBodyParsers(
    {
      set: () => undefined,
      use: (...a: unknown[]) => void chain.push(a),
      useBodyParser: () => 0,
    } as never,
    1024
  );
  const names = chain.map((a) => (a[0] as { name?: string }).name);
  assert.ok(names.indexOf('claimEvidencePathGuard') < names.indexOf('claimEvidenceBodyGuard'));
  assert.ok(names.indexOf('claimEvidencePathGuard') >= 0);
  assert.equal(
    rewriteEvidencePath('/api/v1/claims/%FF/evidence?x=1'),
    '/api/v1/claims/invalid/evidence?x=1'
  );
  assert.equal(
    rewriteEvidencePath('http://h/API/V1/Claims/%E0%A4%A/Evidence/'),
    'http://h/API/V1/Claims/invalid/Evidence/'
  );
  for (const url of [
    `/api/v1/claims/${CLAIM}/evidence`,
    '/api/v1/claims/%FF',
    '/api/v1/claims/deadline',
  ])
    assert.equal(rewriteEvidencePath(url), url);
  assert.equal(hasBody({}), false);
  for (const length of ['0', '00']) assert.equal(hasBody({ 'content-length': length }), false);
  for (const length of ['1', '-0', '0x0', 'abc'])
    assert.equal(hasBody({ 'content-length': length }), true, length);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
});
