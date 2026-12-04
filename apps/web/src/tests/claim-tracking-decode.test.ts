import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeTracking } from '@/features/claim-tracking/tracking-decode';
import { CLAIM, ok, partial, reference, step, tracking } from './claim-tracking-fixture';

// FEAT-CLM-04 Slice B1 (D15): only an exact ClaimTrackingResponse for this claim is shown.
test('AC-CLM-04-13: an on-contract read decodes with its steps in API order', () => {
  const decoded = decodeTracking(ok(), CLAIM);
  assert.ok(decoded);
  assert.deepEqual(
    decoded.events.map((e) => e.kind),
    ['CARRIER_REFERENCE', 'CARRIER_RESPONSE', 'SUPPLEMENT']
  );
  assert.equal(decodeTracking(ok(), CLAIM.toUpperCase())?.claim_id, CLAIM);
  const empty = tracking({
    claim_status: 'DRAFT',
    carrier_reference: null,
    accepted_amount: 0,
    submitted_at: null,
    days_since_submission: null,
    last_response_at: null,
    days_since_last_response: null,
    events: [],
  });
  assert.ok(decodeTracking(ok(empty), CLAIM));
});

test('AC-CLM-04-14: accepted_unpaid decodes closed, with a positive tier or null', () => {
  const unpaid = { accepted_at: '2026-12-01T09:30:00Z', days: 2, aging_tier: 3 };
  assert.ok(decodeTracking(ok(tracking({ accepted_unpaid: unpaid })), CLAIM));
  const early = { ...unpaid, days: 0, aging_tier: null };
  assert.ok(decodeTracking(ok(tracking({ accepted_unpaid: early })), CLAIM));
  for (const bad of [
    { ...unpaid, aging_tier: 0 },
    { ...unpaid, extra: 1 },
    { ...unpaid, accepted_at: null },
    { ...unpaid, days: -1 },
  ])
    assert.equal(decodeTracking(ok(tracking({ accepted_unpaid: bad })), CLAIM), null);
});

test('AC-CLM-04-15: any off-contract 200 decodes to null', () => {
  const cases: unknown[] = [
    null,
    { data: tracking() },
    ok(tracking(), { correlation_id: 'c', replayed: false }),
    ok(tracking({ extra: true })),
    ok(tracking({ claim_id: '22222222-2222-4222-8222-222222222222' })),
    ok(tracking({ claim_status: 'PAID' })),
    ok(tracking({ requested_amount: 2 ** 53 })),
    ok(tracking({ accepted_amount: 1.5 })),
    ok(tracking({ recovered_amount: '0' })),
    ok(tracking({ as_of: '2026-02-30T00:00:00Z' })),
    ok(tracking({ submitted_at: null })),
    ok(tracking({ days_since_last_response: null })),
    ok(tracking({ carrier_reference: '' })),
    ok(tracking({ events_truncated: 'no' })),
    ok(tracking({ events: Array.from({ length: 201 }, (_, i) => step(i)) })),
    ok(tracking({ events: [{ ...reference, outcome: 'REJECTED' }] })),
    ok(tracking({ events: [{ ...partial, accepted_amount: null }] })),
    ok(tracking({ events: [{ ...partial, claim_status: 'SUBMITTED' }] })),
    ok(tracking({ events: [step(1, { accepted_amount: 5 })] })),
    ok(tracking({ events: [step(1, { claim_id: '22222222-2222-4222-8222-222222222222' })] })),
    ok(tracking({ events: [step(1, { kind: 'CLOSE' })] })),
    ok(tracking({ events: [{ ...step(1), note: 'x' }] })),
  ];
  for (const body of cases) assert.equal(decodeTracking(body, CLAIM), null, JSON.stringify(body));
  assert.ok(
    decodeTracking(ok(tracking({ events: Array.from({ length: 200 }, (_, i) => step(i)) })), CLAIM)
  );
});
