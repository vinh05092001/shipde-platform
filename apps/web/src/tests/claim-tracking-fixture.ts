// FEAT-CLM-04 Slice B1: one on-contract tracking read, shared by the claim-tracking unit tests.
export const CLAIM = '11111111-1111-4111-8111-111111111111';
export const USER = '33333333-3333-4333-8333-333333333333';

export const step = (n: number, over: Record<string, unknown> = {}) => ({
  event_id: `44444444-4444-4444-8444-${String(n).padStart(12, '0')}`,
  claim_id: CLAIM,
  kind: 'SUPPLEMENT',
  carrier_reference: null,
  outcome: null,
  accepted_amount: null,
  claim_status: 'SUBMITTED',
  recorded_by: USER,
  recorded_at: '2026-12-02T03:00:00Z',
  ...over,
});

export const reference = step(1, {
  kind: 'CARRIER_REFERENCE',
  carrier_reference: 'GHN-CLM/2026.001',
  claim_status: 'IN_REVIEW',
  recorded_at: '2026-12-01T02:00:00Z',
});
export const partial = step(2, {
  kind: 'CARRIER_RESPONSE',
  outcome: 'ACCEPTED_PARTIAL',
  accepted_amount: 150000,
  claim_status: 'ACCEPTED',
  recorded_at: '2026-12-01T09:30:00Z',
});
export const supplement = step(3, { recorded_at: '2026-12-02T03:00:00Z' });

export const tracking = (over: Record<string, unknown> = {}) => ({
  claim_id: CLAIM,
  claim_status: 'SUBMITTED',
  carrier_reference: 'GHN-CLM/2026.001',
  requested_amount: 300000,
  accepted_amount: 150000,
  recovered_amount: 0,
  as_of: '2026-12-04T05:00:00.123Z',
  submitted_at: '2026-11-30T01:00:00Z',
  days_since_submission: 4,
  last_response_at: '2026-12-01T09:30:00Z',
  days_since_last_response: 2,
  accepted_unpaid: null,
  events: [reference, partial, supplement],
  events_truncated: false,
  ...over,
});

export const ok = (data: unknown = tracking(), meta: unknown = { correlation_id: 'corr-200' }) => ({
  data,
  meta,
});
