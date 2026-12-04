import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { evidenceOutcomeOf } from '@/features/claim-evidence/evidence-api';
import { EVIDENCE_MESSAGES } from '@/features/claim-evidence/evidence-view';
import { CLAIM, checklist, ok } from './claim-evidence-fixture';

// FEAT-CLM-02 Slice B (D13): every answer to GET /claims/{id}/evidence maps to one outcome.
const SECRET = 'internal detail: relation return_evidence_uploads on db-host-7';
const answered = (status: number, body: unknown, header: string | null = null): SessionAnswer => ({
  outcome: 'answered',
  status,
  body,
  headerCorrelation: header,
});
const error = (code: string) => ({
  error: { code, message: SECRET, retryable: false },
  meta: { correlation_id: `corr-${code}` },
});

test('AC-CLM-02-10: an on-contract 200 is loaded with its lookup code', () => {
  const outcome = evidenceOutcomeOf(answered(200, ok()), CLAIM, 'fallback');
  assert.equal(outcome.kind, 'loaded');
  assert.equal(outcome.correlationId, 'corr-200');
  assert.equal(outcome.evidence?.checklist.items.length, 7);
});

test('AC-CLM-02-12: off-contract 200, 400, 5xx and others are unknown and reloadable', () => {
  const offContract = evidenceOutcomeOf(answered(200, ok(checklist({ x: 1 }))), CLAIM, 'f');
  assert.equal(offContract.kind, 'unknown');
  assert.equal(offContract.evidence, undefined);
  for (const [status, code] of [
    [400, 'VALIDATION_ERROR'],
    [409, 'CONFLICT'],
    [500, 'INTERNAL_ERROR'],
    [503, 'SERVICE_UNAVAILABLE'],
  ] as const) {
    const outcome = evidenceOutcomeOf(answered(status, error(code)), CLAIM, 'f');
    assert.equal(outcome.kind, 'unknown', String(status));
    assert.equal(outcome.correlationId, `corr-${code}`);
  }
  assert.equal(EVIDENCE_MESSAGES.unknown.canReload, true);
  // No body: the header lookup code, else the client's own.
  assert.equal(evidenceOutcomeOf(answered(502, null, 'hdr-1'), CLAIM, 'f').correlationId, 'hdr-1');
  assert.equal(evidenceOutcomeOf(answered(502, 'x'), CLAIM, 'client-1').correlationId, 'client-1');
  for (const message of Object.values(EVIDENCE_MESSAGES)) {
    assert.ok(!message.title.includes(SECRET) && !message.detail.includes(SECRET));
  }
});

test('AC-CLM-02-13: 403 and 404 lock, 401 signs out, a replaced session asks to reload', () => {
  const forbidden = evidenceOutcomeOf(answered(403, error('FORBIDDEN')), CLAIM, 'f');
  assert.equal(forbidden.kind, 'forbidden');
  assert.equal(forbidden.correlationId, 'corr-FORBIDDEN');
  assert.equal(EVIDENCE_MESSAGES.forbidden.canReload, false);
  const missing = evidenceOutcomeOf(answered(404, error('RESOURCE_NOT_FOUND')), CLAIM, 'f');
  assert.equal(missing.kind, 'not-found');
  assert.equal(EVIDENCE_MESSAGES['not-found'].canReload, false);
  const expired = evidenceOutcomeOf(
    { outcome: 'expired', status: 401, body: error('SESSION_INVALID'), headerCorrelation: null },
    CLAIM,
    'f'
  );
  assert.deepEqual(expired, { kind: 'session', correlationId: 'corr-SESSION_INVALID' });
  const replaced = evidenceOutcomeOf(
    { outcome: 'replaced', status: 200, body: null, headerCorrelation: 'hdr-r' },
    CLAIM,
    'f'
  );
  assert.deepEqual(replaced, { kind: 'replaced', correlationId: 'hdr-r' });
  assert.equal(EVIDENCE_MESSAGES.replaced.canReload, false);
});
