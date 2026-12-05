import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeList, decodeOpened } from '@/features/return-issues/issue-cases-api';
import {
  caseBody,
  detail,
  evidence,
  listBody,
  OTHER_RETURN,
  RETURN_ID,
} from './return-issue-fixtures';

// FEAT-RET-06 Slice B, AC-RET-06-14: the closed list decoder; AC-RET-06-16: the open decoder.
test('a published list decodes in order with its discrepancy and evidence', () => {
  const second = detail({
    id: '00000000-0000-4000-8000-0000000000c2',
    issue_type: 'MISSING_ITEM',
    evidence: [],
  });
  const read = decodeList(listBody([detail(), second]), RETURN_ID);
  assert.equal(read?.correlationId, 'corr-list');
  assert.deepEqual(
    read?.cases.map((c) => c.issue_type),
    ['DAMAGED', 'MISSING_ITEM']
  );
  assert.equal(read?.cases[0].discrepancy.amount, 0);
  assert.equal(read?.cases[0].evidence[0].checksum_sha256, 'a'.repeat(64));
  assert.deepEqual(decodeList(listBody([]), RETURN_ID)?.cases, []);
  // The return id compares as a UUID whatever its letter case.
  assert.ok(decodeList(listBody([detail({ return_id: RETURN_ID.toUpperCase() })]), RETURN_ID));
});

test('every off-contract list is refused whole', () => {
  const four = [1, 2, 3, 4].map((n) => detail({ id: `00000000-0000-4000-8000-00000000000${n}` }));
  const refused = [
    listBody([detail({ file_name: 'leak.png' })]),
    listBody([detail({ return_id: OTHER_RETURN })]),
    listBody(four),
    listBody([detail(), detail()]),
    listBody([detail({ issue_type: 'LOST' })]),
    listBody([detail({ evidence: [evidence({ storage_key: 'merchants/x' })] })]),
    listBody([detail({ evidence: [evidence({ file_size: -1 })] })]),
    listBody([detail({ opened_at: '2026-13-01T00:00:00Z' })]),
    listBody([detail({ waybill: ' ' })]),
    listBody([detail({ discrepancy: { ...detail().discrepancy, status: 'CLOSED' } })]),
    listBody([detail()], { meta: { correlation_id: '' } }),
    listBody([detail()], { success: false }),
    listBody([detail()], { extra: 1 }),
    null,
  ];
  for (const body of refused) assert.equal(decodeList(body, RETURN_ID), null);
});

test('201 is a new case, 200 the stored one, and the answer must match the command', () => {
  assert.deepEqual(decodeOpened(caseBody(), 201, RETURN_ID, 'DAMAGED'), {
    created: true,
    caseId: caseBody().data.id,
    correlationId: 'corr-open',
  });
  const replay = decodeOpened(caseBody({ evidence_attachment_ids: [] }), 200, RETURN_ID, 'DAMAGED');
  assert.equal(replay?.created, false);
  // A new case always has evidence; another return or type is not this command's answer.
  assert.equal(
    decodeOpened(caseBody({ evidence_attachment_ids: [] }), 201, RETURN_ID, 'DAMAGED'),
    null
  );
  assert.equal(decodeOpened(caseBody(), 201, OTHER_RETURN, 'DAMAGED'), null);
  assert.equal(decodeOpened(caseBody(), 201, RETURN_ID, 'WRONG_ITEM'), null);
  assert.equal(decodeOpened(caseBody({ amount: 0 }), 201, RETURN_ID, 'DAMAGED'), null);
});
