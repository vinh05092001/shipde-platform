import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { SessionAnswer } from '@/features/claim-policies/session-request';
import { trackingOutcomeOf } from '@/features/claim-tracking/tracking-api';
import { TRACKING_MESSAGES } from '@/features/claim-tracking/tracking-view';
import { CLAIM, ok, tracking } from './claim-tracking-fixture';

// FEAT-CLM-04 Slice B1 (D16): every answer to GET /claims/{id}/tracking-events maps to one outcome.
const SECRET = 'internal detail: relation claim_tracking_events on db-host-7';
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

test('AC-CLM-04-13: an on-contract 200 is loaded with its lookup code', () => {
  const outcome = trackingOutcomeOf(answered(200, ok()), CLAIM, 'fallback');
  assert.equal(outcome.kind, 'loaded');
  assert.equal(outcome.correlationId, 'corr-200');
  assert.equal(outcome.tracking?.events.length, 3);
});

test('AC-CLM-04-15: off-contract 200, 400, 413, 409, 5xx are unknown and reloadable', () => {
  const offContract = trackingOutcomeOf(answered(200, ok(tracking({ x: 1 }))), CLAIM, 'f');
  assert.equal(offContract.kind, 'unknown');
  assert.equal(offContract.tracking, undefined);
  for (const [status, code] of [
    [400, 'VALIDATION_ERROR'],
    [413, 'PAYLOAD_TOO_LARGE'],
    [409, 'CONFLICT'],
    [500, 'INTERNAL_ERROR'],
    [503, 'SERVICE_UNAVAILABLE'],
  ] as const) {
    const outcome = trackingOutcomeOf(answered(status, error(code)), CLAIM, 'f');
    assert.equal(outcome.kind, 'unknown', String(status));
    assert.equal(outcome.correlationId, `corr-${code}`);
  }
  assert.equal(TRACKING_MESSAGES.unknown.canReload, true);
  // No body: the header lookup code, else the client's own.
  assert.equal(trackingOutcomeOf(answered(502, null, 'hdr-1'), CLAIM, 'f').correlationId, 'hdr-1');
  assert.equal(trackingOutcomeOf(answered(502, 'x'), CLAIM, 'client-1').correlationId, 'client-1');
  // Server text never reaches a message.
  for (const message of Object.values(TRACKING_MESSAGES)) {
    assert.ok(!message.title.includes(SECRET) && !message.detail.includes(SECRET));
  }
});

test('AC-CLM-04-16: 403 and 404 lock, 401 signs out, a replaced session asks to reload', () => {
  const forbidden = trackingOutcomeOf(answered(403, error('FORBIDDEN')), CLAIM, 'f');
  assert.equal(forbidden.kind, 'forbidden');
  assert.equal(forbidden.correlationId, 'corr-FORBIDDEN');
  assert.equal(TRACKING_MESSAGES.forbidden.canReload, false);
  const missing = trackingOutcomeOf(answered(404, error('RESOURCE_NOT_FOUND')), CLAIM, 'f');
  assert.equal(missing.kind, 'not-found');
  assert.equal(TRACKING_MESSAGES['not-found'].canReload, false);
  const expired = trackingOutcomeOf(
    { outcome: 'expired', status: 401, body: error('SESSION_INVALID'), headerCorrelation: null },
    CLAIM,
    'f'
  );
  assert.deepEqual(expired, { kind: 'session', correlationId: 'corr-SESSION_INVALID' });
  const replaced = trackingOutcomeOf(
    { outcome: 'replaced', status: 200, body: null, headerCorrelation: 'hdr-r' },
    CLAIM,
    'f'
  );
  assert.deepEqual(replaced, { kind: 'replaced', correlationId: 'hdr-r' });
  assert.equal(TRACKING_MESSAGES.replaced.canReload, false);
});
