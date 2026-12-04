import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeCase, outcomeOf } from '@/features/finding-cases/finding-case-api';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { FINDING, caseBody, caseData, errorBody } from './finding-case-fixtures';

// FEAT-CAS-01 Slice B (D12): only an exact FindingCaseResponse for the finding is a case.
const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});

test('AC-CAS-01-07: an exact FindingCaseResponse decodes, null levels included', () => {
  const decoded = decodeCase(caseBody(), FINDING);
  assert.equal(decoded?.suspected_vnd, 1250000);
  assert.equal(decoded?.verified_vnd, null);
  assert.equal(
    decodeCase(caseBody({ verified_vnd: 0, accepted_vnd: 5 }), FINDING)?.accepted_vnd,
    5
  );
  assert.ok(decodeCase(caseBody(), FINDING.toUpperCase()), 'ids compare case-insensitively');
});

test('AC-CAS-01-11: an off-contract body is not a case', () => {
  const extra = { ...caseBody(), success: true };
  const cases: unknown[] = [
    null,
    extra,
    { data: { ...caseData(), note: 'x' }, meta: { correlation_id: 'c' } },
    caseBody({ finding_id: '55555555-5555-4555-8555-555555555555' }),
    caseBody({ status: 'OPENED' }),
    caseBody({ suspected_vnd: 1.5 }),
    caseBody({ suspected_vnd: -1 }),
    caseBody({ suspected_vnd: '1250000' }),
    caseBody({ verified_vnd: 2 ** 53 }),
    caseBody({ received_vnd: undefined }),
    caseBody({ opened_at: 'yesterday' }),
    caseBody({ finding: { ...caseData().finding, type: 'D9_OTHER' } }),
    caseBody({ finding: { ...caseData().finding, extra: 1 } }),
    { data: caseData(), meta: { correlation_id: 'c', replayed: false } },
  ];
  for (const body of cases) assert.equal(decodeCase(body, FINDING), null, JSON.stringify(body));
});

test('AC-CAS-01-07/08: 200 is a case, 201 is a created case', () => {
  const read = outcomeOf(answered(200, caseBody()), FINDING, 'fallback');
  assert.equal(read.kind, 'case');
  assert.equal(read.created, false);
  assert.equal(read.correlationId, 'corr-ok');
  assert.equal(outcomeOf(answered(201, caseBody()), FINDING, 'f').created, true);
  assert.equal(outcomeOf(answered(200, { data: null }), FINDING, 'f').kind, 'unknown');
});

test('AC-CAS-01-08/09: a 404 is "not opened" only for CASE_NOT_OPENED', () => {
  const notOpened = outcomeOf(answered(404, errorBody('CASE_NOT_OPENED')), FINDING, 'f');
  assert.deepEqual(notOpened, { kind: 'not-opened', correlationId: 'corr-CASE_NOT_OPENED' });
  assert.equal(
    outcomeOf(answered(404, errorBody('RESOURCE_NOT_FOUND')), FINDING, 'f').kind,
    'not-found'
  );
  assert.equal(outcomeOf(answered(404, null), FINDING, 'f').kind, 'not-found');
  assert.equal(outcomeOf(answered(403, errorBody('FORBIDDEN')), FINDING, 'f').kind, 'forbidden');
});

test('AC-CAS-01-10/11: 401, replaced, 409, 400 and 5xx map by status; message is never kept', () => {
  const expired: SessionAnswer = {
    ...answered(401, errorBody('SESSION_INVALID')),
    outcome: 'expired',
  };
  assert.deepEqual(outcomeOf(expired, FINDING, 'f'), {
    kind: 'session',
    correlationId: 'corr-SESSION_INVALID',
  });
  const replaced: SessionAnswer = { ...answered(200, null), outcome: 'replaced' };
  assert.equal(outcomeOf(replaced, FINDING, 'f').kind, 'replaced');
  assert.equal(outcomeOf(answered(409, errorBody('CONFLICT')), FINDING, 'f').kind, 'conflict');
  assert.equal(
    outcomeOf(answered(400, errorBody('VALIDATION_ERROR')), FINDING, 'f').kind,
    'rejected'
  );
  const down = outcomeOf(answered(503, null, 'hdr-1'), FINDING, 'fallback');
  assert.deepEqual(down, { kind: 'unknown', correlationId: 'hdr-1' });
  assert.equal(outcomeOf(answered(500, null), FINDING, 'fallback').correlationId, 'fallback');
  assert.ok(
    !JSON.stringify(outcomeOf(answered(409, errorBody('CONFLICT')), FINDING, 'f')).includes(
      'internal'
    )
  );
});
